from django.conf import settings
from django.db import models
from pgvector.django import HnswIndex, VectorField


from django.db.models import Q

class KBLogicalDocument(models.Model):
    doc_id = models.CharField(max_length=60, unique=True)
    title = models.CharField(max_length=300)
    department = models.CharField(max_length=100)



class KBDocument(models.Model):


    class Source(models.TextChoices):
        UPLOAD = "upload"
        CONSOLIDATED = "consolidated"
        FOLDER = "folder"

    class State(models.TextChoices):
        """Where the document is in its life. Only LIVE documents are used by the chat.

        upload -> PROCESSING -> AWAITING_AUDIT -> LIVE                (new document)
                                               -> AWAITING_APPROVAL  (replaces another document:
                                                                      an auditor must approve it)
                            -> FAILED (chunking / embedding failed)
        AWAITING_APPROVAL -> LIVE (approved) or REJECTED (rejected)
        """

        PROCESSING = "processing"
        AWAITING_AUDIT = "awaiting_audit"
        LIVE = "live"
        AWAITING_APPROVAL = "awaiting_approval"
        REJECTED = "rejected"
        FAILED = "failed"
        BUILDING = "building"  # accepted: the worker is creating the final document
        APPROVED = "approved"  # an upload that is now part of the final document (kept as history)
        ARCHIVED = "archived"  # a previous final document, replaced by a newer one


    is_active = models.BooleanField(default=False)

    logical_document = models.ForeignKey(
            KBLogicalDocument,
            on_delete=models.PROTECT,
            related_name="documents",
            null=True,
            blank=True,
        )

    # Uploads: the standard name "uploads/<doc_id>__v<version>.md" (see kb/standards.py).
    # Seeded documents: their original file name.
    path = models.CharField(max_length=500, unique=True)
    # Stable ID shared by all versions of a document. Empty for seeded documents without one.
    doc_id = models.CharField(max_length=60, blank=True, db_index=True,
                              help_text="Stable ID shared by all versions of one document (v1, v2, ...). Empty for seeded documents without one.")
    title = models.CharField(max_length=300)

    version = models.CharField(max_length=50, blank=True, help_text="Version label from the front matter, e.g. '2.0'.")
    effective_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=50, blank=True)
    owner = models.CharField(max_length=200, blank=True,  help_text="Person or team responsible for the document.")

    audience = models.CharField(max_length=50, blank=True,  help_text="Group the content is written for. Shown to the judge together with the region.")
    # Departments allowed to see this document in chat. Empty list = everyone.
    departments = models.JSONField(default=list, blank=True,
                                   help_text="Departments allowed to see this document in chat. Empty list = visible to everyone.",)
    metadata = models.JSONField(default=dict, blank=True)
    content_hash = models.CharField(max_length=64,  help_text="SHA-256 fingerprint of the file content, used to detect changes.")
    updated_at = models.DateTimeField(auto_now=True)

    # Upload and life-cycle tracking. Defaults describe the existing (seeded) knowledge base.
    source = models.CharField(max_length=20, choices=Source.choices, default=Source.FOLDER)
    state = models.CharField(max_length=20, choices=State.choices, default=State.LIVE, db_index=True,  help_text="Life-cycle step. Only 'live' documents are used by chat.",)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="uploaded_documents"
    )
    uploaded_at = models.DateTimeField(null=True, blank=True)
    original_name = models.CharField(max_length=255, blank=True)  # file name as uploaded
    # Uploads: file name inside UPLOAD_DIR. Seeded documents: full path of the source file.
    file_path = models.CharField(max_length=500, blank=True)
    # The document this one is a new version of (it becomes "superseded" when this one is approved).
    replaces = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="replaced_by",
                                  help_text="The older document this one is a new version of. It becomes 'superseded' when this one is approved.",
)
    error = models.TextField(blank=True)  # why processing failed
    # The auditor's decision on a new version.
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="reviewed_documents",
        help_text="Auditor who approved or rejected this version.",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "kb_documents"
        ordering = ["path"]
        constraints = [
        models.UniqueConstraint(
            fields=["logical_document"],
            condition=Q(
                source="consolidated",
                is_active=True,
            ),
            name="unique_active_consolidated_document",
        ),
    ]
        

    def __str__(self) -> str:
        return self.path


class KBChunk(models.Model):
    document = models.ForeignKey(KBDocument, on_delete=models.CASCADE, related_name="chunks",
                                 help_text="The document this chunk was cut from. Deleting the document deletes its chunks.",)
    position = models.PositiveIntegerField(help_text="Order of the chunk inside its document, starting at 0.")
    heading_path = models.CharField(max_length=500, blank=True, help_text="Headings above this chunk, e.g. 'Refund Policy > India > Refund window'. Keeps conditions attached to the text.",
    )

    text = models.TextField()
    content_hash = models.CharField(max_length=64, db_index=True,help_text="SHA-256 of heading path + text. Used to cache verdicts for unchanged pairs.",)
    embedding = VectorField(dimensions=settings.EMBED_DIM,   help_text="Titan embedding of heading path + text. Used by pgvector similarity search.")

    class Meta:
        db_table = "kb_chunks"
        ordering = ["document_id", "position"]
        indexes = [
            HnswIndex(
                name="kb_chunks_embedding_hnsw",
                fields=["embedding"],
                m=16,
                ef_construction=64,
                opclasses=["vector_cosine_ops"],
            )
        ]

    def __str__(self) -> str:
        return f"{self.document.path} #{self.position}"


class SectionChange(models.Model):
    """One section of a new version, compared with the active final document.
    The auditor picks the old or the new text of every modified section; the final document is built from these rows."""

    class ChangeType(models.TextChoices):
        UNCHANGED = "unchanged"
        MODIFIED = "modified"
        ADDED = "added"  # only in the new version: included in the final document
        MISSING = "missing"  # only in the final document: kept

    class CheckedBy(models.TextChoices):
        JUDGE = "judge"  # one Claude call
        AGENT = "agent"  # LangGraph agent, used when the judge is unsure

    class Choice(models.TextChoices):
        OLD = "old"
        NEW = "new"

    document = models.ForeignKey(KBDocument, on_delete=models.CASCADE, related_name="section_changes",
                                 help_text="The new version these changes belong to.")
    position = models.PositiveIntegerField(help_text="Order of the section in the final document, starting at 0.")
    heading = models.CharField(max_length=500)
    level = models.PositiveSmallIntegerField(help_text="Heading level: 1 = '#', 2 = '##', 0 = text before the first heading.")
    change_type = models.CharField(max_length=20, choices=ChangeType.choices)
    old_text = models.TextField(blank=True)
    new_text = models.TextField(blank=True)

    # Claude's explanation (modified sections only).
    ai_label = models.CharField(max_length=30, blank=True, help_text="contradiction / same_meaning / unsure / ...")
    ai_reason = models.TextField(blank=True)
    checked_by = models.CharField(max_length=10, choices=CheckedBy.choices, blank=True)

    choice = models.CharField(max_length=3, choices=Choice.choices, blank=True,
                              help_text="The auditor's pick for a modified section. Empty = not decided yet.")

    class Meta:
        db_table = "kb_section_changes"
        ordering = ["document_id", "position"]
        constraints = [
            models.UniqueConstraint(fields=["document", "position"], name="unique_section_position_per_document"),
        ]

    def __str__(self) -> str:
        return f"{self.document.path}: {self.heading} ({self.change_type})"
