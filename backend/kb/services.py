"""Uploads and the document life cycle: the knowledge base's own logic.

The auditor still READS the knowledge base through the read-only adapter (core/kb_adapter.py).
Changes to documents (upload, processing, publishing after an audit, approve / reject) go
through the functions in this file only.

Flow of an upload:
  save_upload()          checks the file + metadata (kb/standards.py), names it
                         uploads/<doc_id>__v<version>.md, saves the file, then the row (state PROCESSING)
  process_document()     worker: chunk + embed + save all chunks at once.
                         First version -> BUILDING, new version -> AWAITING_AUDIT (waits to be compared)
  save_section_changes() worker: AWAITING_AUDIT -> compared with the final document, section by section
                         (core/version_comparison.py) -> AWAITING_APPROVAL
  create_final()         worker: BUILDING -> creates the final document (LIVE, the only one the chat uses);
                         the upload itself becomes APPROVED and is kept as history
  publish_after_audit()  NOT USED any more (old audit between different files)
  approve_version()      auditor: saves the old/new pick of every modified section -> BUILDING
  reject_version()       auditor: new version -> REJECTED, the final document stays as it is
"""
from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import yaml
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, Q, QuerySet
from django.utils import timezone

from accounts.roles import allowed_departments, department_of
from core.chunking import (
    build_consolidated_document,
    chunk_markdown,
    duplicate_sections,
    extract_markdown_sections,
    parse_document,
    sha256,
)

from . import standards
from .models import KBChunk, KBDocument, SectionChange

UPLOAD_STATUSES = ("active", "draft")  # "superseded" is only ever set by an approval
VISIBILITY_DEPARTMENT = "department"
VISIBILITY_EVERYONE = "everyone"
VERSION_NUMBER_RE = re.compile(r"\d+")
# Uploads in these states are not finished yet: no other version of the same document may be uploaded.
PENDING_STATES = (
    KBDocument.State.PROCESSING,
    KBDocument.State.AWAITING_AUDIT,
    KBDocument.State.AWAITING_APPROVAL,
    KBDocument.State.BUILDING,
)
UNUSED_STATES = (KBDocument.State.FAILED, KBDocument.State.REJECTED)

Embed = Callable[[str], list[float]]


class UploadError(Exception):
    """A problem the user can fix (shown to them as a 400 error)."""


@dataclass
class UploadFields:
    """Values from the upload form. Empty values are filled from the file's front-matter and, for a
    new version, from the document it replaces. The version is never typed: the system sets it."""

    title: str = ""
    doc_id: str = ""
    # effective_date: str = ""
    status: str = ""
    owner: str = ""
    audience: str = ""
    visibility: str = VISIBILITY_DEPARTMENT
    replaces_id: int | None = None


@dataclass
class StandardName:
    doc_id: str
    version: int
    path: str
    replaces: KBDocument | None


# ---------- who can see what ----------


def visible_documents(user) -> QuerySet[KBDocument]:
    """Documents this user may see in lists: auditors see all; others see LIVE documents open to
    everyone or to their department, plus everything they uploaded themselves."""
    qs = KBDocument.objects.annotate(chunk_count=Count("chunks")).select_related("uploaded_by")
    departments = allowed_departments(user)
    if departments is None:
        return qs
    open_to_user = Q(departments=[])
    for name in departments:
        open_to_user |= Q(departments__contains=[name])
    return qs.filter((open_to_user & Q(state=KBDocument.State.LIVE)) | Q(uploaded_by=user))


def read_original(doc: KBDocument) -> str:
    if not doc.file_path:
        raise UploadError("The original file of this document is not available.")
    path = Path(doc.file_path) if doc.source == KBDocument.Source.FOLDER else _upload_dir() / doc.file_path
    try:
        return path.read_text(encoding="utf-8")
    except OSError as exc:
        raise UploadError("The original file of this document could not be read.") from exc


# ---------- the standard name ----------


def family_id(doc: KBDocument) -> str:
    """The doc_id of a document; seeded documents without one get it from their title."""
    return doc.doc_id or standards.slugify_doc_id(doc.title)


def _version_number(value: str) -> int:
    match = VERSION_NUMBER_RE.search(value or "")
    return int(match.group()) if match else 0


def _doc_id_taken(doc_id: str) -> KBDocument | None:
    """A document already uses this ID (seeded documents without an ID count by their title)."""
    found = KBDocument.objects.filter(doc_id=doc_id).first()
    if found:
        return found
    for doc in KBDocument.objects.filter(doc_id="").only("id", "title", "path"):
        if standards.slugify_doc_id(doc.title) == doc_id:
            return doc
    return None


def _replaced_document(user, replaces_id: int | None) -> KBDocument | None:
    if replaces_id is None:
        return None
    doc = visible_documents(user).filter(pk=replaces_id).first()
    if doc is None:
        raise UploadError("The document to replace does not exist or you cannot see it.")
    if doc.state != KBDocument.State.LIVE:
        raise UploadError("Only a live document can be replaced.")
    return doc


def _refuse_if_pending(logical_document: KBLogicalDocument | None) -> None:
    """One version at a time: otherwise it could be compared with a final document that is about to change."""
    if logical_document is None:
        return
    pending = logical_document.documents.filter(source=KBDocument.Source.UPLOAD, state__in=PENDING_STATES).first()
    if pending is not None:
        raise UploadError(
            f"Version {pending.version} of '{pending.title}' is still being processed or reviewed. "
            "Upload the next version after an auditor has approved or rejected it."
        )


def resolve_name(user, doc_id: str, replaces_id: int | None, title: str = "") -> StandardName:
    """Work out uploads/<doc_id>__v<version>.md.
    New version: the ID of the replaced document, version = highest so far + 1 (rejected and failed
    versions count too, so a name is never reused). New document: the given ID (or one made from the
    title), which must not be used yet; version 1. An ID whose uploads all failed or were rejected is free
    again and continues with the next version number."""
    replaces = _replaced_document(user, replaces_id)
    if replaces is not None:
        _refuse_if_pending(replaces.logical_document)
        family = family_id(replaces)
        versions = [_version_number(v) for v in KBDocument.objects.filter(doc_id=family).values_list("version", flat=True)]
        version = max(versions + [_version_number(replaces.version)]) + 1
        return StandardName(family, version, standards.standard_path(family, version), replaces)

    doc_id = (doc_id or standards.slugify_doc_id(title)).strip()
    if not doc_id:
        raise UploadError("Enter a Document ID (or a title to make one from).")
    if not standards.is_valid_doc_id(doc_id):
        raise UploadError(
            f"Document ID '{doc_id}' is not valid: use lowercase letters, digits and hyphens "
            f"(e.g. refund-policy-uae), at most {standards.DOC_ID_MAX} characters."
        )
    earlier = KBDocument.objects.filter(doc_id=doc_id)
    if earlier.exists() and not earlier.exclude(state__in=UNUSED_STATES).exists():
        version = max(_version_number(v) for v in earlier.values_list("version", flat=True)) + 1
        return StandardName(doc_id, version, standards.standard_path(doc_id, version), None)
    existing = _doc_id_taken(doc_id)
    if existing is not None:
        raise UploadError(
            f"Document ID '{doc_id}' is already used by '{existing.title}' ({existing.path}). "
            "To update that document, choose 'New version of' instead."
        )
    return StandardName(doc_id, 1, standards.standard_path(doc_id, 1), None)


def preview_name(user, doc_id: str, replaces_id: int | None, title: str = "") -> dict:
    """For the upload form: the name the document would get, or why it cannot get one."""
    try:
        name = resolve_name(user, doc_id, replaces_id, title)
    except UploadError as exc:
        return {"doc_id": doc_id, "version": None, "name": None, "error": str(exc)}
    return {"doc_id": name.doc_id, "version": name.version, "name": name.path, "error": ""}


# ---------- upload ----------


def _upload_dir() -> Path:
    return Path(settings.UPLOAD_DIR)


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")  # also removes a byte-order mark added by some Windows editors
    except UnicodeDecodeError as exc:
        raise UploadError("The file must be UTF-8 text.") from exc


def _choice(value: str, allowed: list[str], label: str, required: bool) -> str:
    """Match a value to the allowed list, ignoring case; returns the standard spelling."""
    value = (value or "").strip()
    if not value:
        if required:
            raise UploadError(f"{label} is required.")
        return ""
    for option in allowed:
        if option.lower() == value.lower():
            return option
    raise UploadError(f"{label} must be one of: {', '.join(allowed)}.")


def _departments_for(user, visibility: str) -> list[str]:
    if visibility == VISIBILITY_EVERYONE:
        return []
    if visibility != VISIBILITY_DEPARTMENT:
        raise UploadError("Visibility must be 'department' or 'everyone'.")
    department = department_of(user)
    if not department:
        raise UploadError("Your account has no department. Choose 'everyone', or ask an admin to set your department.")
    return [department]

from django.db import IntegrityError, transaction

from .models import KBLogicalDocument, KBDocument

def save_upload(user, file_name: str, data: bytes, fields: UploadFields) -> KBDocument:
    """Check the upload, name it by the standard, save the file, then the database row (state PROCESSING).
    The worker picks it up from there. Raises UploadError with a readable message."""

    # 1. The file itself.
    if not file_name.lower().endswith(".md"):
        raise UploadError("Only Markdown files (.md) can be uploaded.")
    max_bytes = int(settings.UPLOAD_MAX_MB * 1024 * 1024)
    
    if len(data) > max_bytes:
        raise UploadError(f"The file is larger than {settings.UPLOAD_MAX_MB:g} MB.")
    raw = _decode(data)
    
    try:
        meta, body = parse_document(raw)
    except yaml.YAMLError as exc:
        raise UploadError("The front-matter (the --- block at the top) is not valid YAML.") from exc
    
    if not chunk_markdown(body):
        raise UploadError("The document has no text.")

    repeated = duplicate_sections(extract_markdown_sections(body))
    if repeated:
        raise UploadError(f"Two sections have the same name: {', '.join(repeated)}. Give every section its own name.")

    
    # 2. The same content must not be uploaded twice.
    content_hash = sha256(raw)
    duplicate = (
        KBDocument.objects.filter(content_hash=content_hash)
        .exclude(state__in=[KBDocument.State.REJECTED, KBDocument.State.FAILED])
        .first()
    )
    if duplicate:
        raise UploadError(f"This exact content already exists as '{duplicate.path}'.")

    
    # 3. Name: uploads/<doc_id>__v<version>.md
    def from_meta(key: str) -> str:
        return str(meta.get(key) or "").strip()

    name = resolve_name(
        user, fields.doc_id.strip() or from_meta("doc_id"), fields.replaces_id, fields.title or from_meta("title")
    )
    old = name.replaces

    
    # 4. Metadata: form first, then front-matter, then (new version) the replaced document.
    def pick(form_value: str, key: str) -> str:
        return (form_value or "").strip() or from_meta(key) or (str(getattr(old, key) or "") if old else "")

    
    title = pick(fields.title, "title")
    if not title:
        raise UploadError("Title is required.")
    
    if len(title) > standards.TITLE_MAX:
        raise UploadError(f"Title must be at most {standards.TITLE_MAX} characters.")
    
    owner = _choice(pick(fields.owner, "owner"), standards.OWNERS, "Owner", required=True)
    audience = _choice(pick(fields.audience, "audience"), standards.AUDIENCES, "Audience", required=False)
    status = _choice(fields.status or from_meta("status"), list(UPLOAD_STATUSES), "Status", required=True)
    # effective_date = parse_date(fields.effective_date.strip() or meta.get("effective_date"))
    
    # if effective_date is None:
    #     raise UploadError("Effective date is required (YYYY-MM-DD).")
    
    departments = _departments_for(user, fields.visibility)

    # 5. Save the file first, then create the database records.
    stored_name = f"{uuid.uuid4().hex[:12]}-{Path(name.path).name}"
    target = _upload_dir() / stored_name
    print("^^^^^^^^^^^^^^^^^^^^^^^^^^^ target is ", target)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)

    try:
        with transaction.atomic():

            # First-time upload: create a new logical document.
            if old is None:
                logical_document, created = KBLogicalDocument.objects.get_or_create(
                    doc_id=name.doc_id,
                    defaults={"title": title, "department": owner},
                )
                if not created:  # every earlier upload with this ID failed or was rejected
                    logical_document.title = title
                    logical_document.department = owner
                    logical_document.save(update_fields=["title", "department"])

            # Subsequent upload: reuse the existing logical document.
            else:
                logical_document = old.logical_document

                if logical_document is None:
                    raise UploadError(
                        "The previous version is not linked to a logical document."
                    )

            # Checked again with the row locked, so two uploads at the same moment cannot both pass.
            KBLogicalDocument.objects.select_for_update().get(pk=logical_document.pk)
            _refuse_if_pending(logical_document)
            if old is not None and not KBDocument.objects.filter(pk=old.pk, state=KBDocument.State.LIVE).exists():
                raise UploadError("The document was updated in the meantime. Please choose it again.")

            # Create the original uploaded document.
            doc = KBDocument.objects.create(
                logical_document=logical_document,
                path=name.path,
                doc_id=name.doc_id,
                title=title,
        
                version=str(name.version),
                # effective_date=effective_date,
                status=status,
                owner=owner,
           
                audience=audience,
                departments=departments,
                metadata={k: str(v) for k, v in meta.items()},
                content_hash=content_hash,
                source=KBDocument.Source.UPLOAD,
                state=KBDocument.State.PROCESSING,
                is_active=False,
                uploaded_by=user,
                uploaded_at=timezone.now(),
                original_name=file_name[:255],
                file_path=stored_name,
                replaces=old,
            )

            return doc

    except IntegrityError as exc:
            target.unlink(missing_ok=True)
            raise UploadError(
                f"'{name.path}' was just created by another upload. Please try again."
            ) from exc

    except Exception:
            target.unlink(missing_ok=True)
            raise


# ---------- processing (worker) ----------


def process_document(doc: KBDocument, embed: Embed) -> None:
    """Chunk + embed one uploaded document and save all its chunks at once.
    Success: a first version -> BUILDING (nothing to compare it with, so it becomes the final document),
    a new version -> AWAITING_AUDIT. Any error -> FAILED with the reason (no chunks are kept)."""
    print("****************** inside processing doc func")
    try:
        raw = read_original(doc)
        _, body = parse_document(raw)
        chunks = chunk_markdown(body, default_title=doc.title)
        vectors = [embed(chunk.embed_text()) for chunk in chunks]  # Bedrock calls happen before any write
        with transaction.atomic():
            doc.chunks.all().delete()  # in case an earlier attempt left something behind
            KBChunk.objects.bulk_create(
                [
                    KBChunk(
                        document=doc,
                        position=chunk.position,
                        heading_path=chunk.heading_path,
                        text=chunk.text,
                        content_hash=chunk.content_hash,
                        embedding=vector,
                    )
                    for chunk, vector in zip(chunks, vectors)
                ]
            )
            doc.state = KBDocument.State.AWAITING_AUDIT if doc.replaces_id else KBDocument.State.BUILDING
            doc.error = ""
            doc.save(update_fields=["state", "error", "updated_at"])
    except Exception as exc:
        doc.state = KBDocument.State.FAILED
        doc.error = str(exc)[:2000] or exc.__class__.__name__
        doc.save(update_fields=["state", "error", "updated_at"])


def claim_and_process_next(embed: Embed) -> KBDocument | None:
    """Take the oldest document waiting for processing and process it.
    The row stays locked while it is processed (SKIP LOCKED), so two workers never take the same one."""
    print("************* inside claim and pricess next func")
    with transaction.atomic():
        doc = (
            KBDocument.objects.select_for_update(skip_locked=True)
            .filter(state=KBDocument.State.PROCESSING)
            .order_by("id")
            .first()
        )
        if doc is None:
            return None
        process_document(doc, embed)
    return doc


# ---------- the final document (worker) ----------


def active_final(logical_document: KBLogicalDocument) -> KBDocument | None:
    """The final document the chat uses now. The database allows only one per logical document."""
    return logical_document.documents.filter(source=KBDocument.Source.CONSOLIDATED, is_active=True).first()


def create_final(doc: KBDocument, embed: Embed) -> KBDocument | None:
    """Create the final document from an accepted upload (state BUILDING) and make it the active one.
    A first version is copied as it is; a new version is built from its section changes and the auditor's picks.
    Success: the previous final -> ARCHIVED, the upload -> APPROVED. Any error -> the previous final stays active;
    a first version is FAILED, a new version goes back to the auditor. Returns the final document, or None."""
    target: Path | None = None
    changes: list[dict] = []
    try:
        changes = list(
            doc.section_changes.order_by("position").values(
                "change_type", "heading", "level", "old_text", "new_text", "choice"
            )
        )
        logical = doc.logical_document
        if logical is None:
            raise UploadError("The document is not linked to a logical document.")

        if changes:
            body = build_consolidated_document(changes)
        elif doc.replaces_id:
            raise UploadError("This version was not compared with the final document.")
        else:
            _, body = parse_document(read_original(doc))
        version = str(_version_number(doc.version) or 1)
        header = {"doc_id": logical.doc_id, "title": doc.title, "version": version, "owner": doc.owner}
        raw = f"---\n{yaml.safe_dump(header, sort_keys=False, allow_unicode=True)}---\n\n{body.strip()}\n"

        # Text that was embedded before (in any version of this document) is not sent to Bedrock again.
        chunks = chunk_markdown(body, default_title=doc.title)
        known = dict(
            KBChunk.objects.filter(
                document__logical_document=logical, content_hash__in=[c.content_hash for c in chunks]
            ).values_list("content_hash", "embedding")
        )
        vectors = [known[c.content_hash] if c.content_hash in known else embed(c.embed_text()) for c in chunks]

        path = f"final/{logical.doc_id}__v{version}.md"
        stored_name = f"{uuid.uuid4().hex[:12]}-final-{Path(path).name}"
        target = _upload_dir() / stored_name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(raw, encoding="utf-8", newline="\n")

        with transaction.atomic():  # all or nothing: the chat never sees two finals, or none
            logical.documents.filter(source=KBDocument.Source.CONSOLIDATED, is_active=True).update(
                is_active=False, state=KBDocument.State.ARCHIVED
            )
            final = KBDocument.objects.create(
                logical_document=logical,
                path=path,
                doc_id=logical.doc_id,
                title=doc.title,
                version=version,
                status=doc.status,
                owner=doc.owner,
                audience=doc.audience,
                departments=doc.departments,
                metadata=header,
                content_hash=sha256(raw),
                source=KBDocument.Source.CONSOLIDATED,
                state=KBDocument.State.LIVE,
                is_active=True,
                uploaded_at=timezone.now(),
                file_path=stored_name,
            )
            KBChunk.objects.bulk_create(
                [
                    KBChunk(
                        document=final,
                        position=chunk.position,
                        heading_path=chunk.heading_path,
                        text=chunk.text,
                        content_hash=chunk.content_hash,
                        embedding=vector,
                    )
                    for chunk, vector in zip(chunks, vectors)
                ]
            )
            logical.title = doc.title
            logical.department = doc.owner
            logical.save(update_fields=["title", "department"])
            doc.state = KBDocument.State.APPROVED
            doc.is_active = False
            doc.error = ""
            doc.save(update_fields=["state", "is_active", "error", "updated_at"])
        return final
    except Exception as exc:
        if target is not None:
            target.unlink(missing_ok=True)
        # A reviewed version goes back to the auditor, so it can be approved again.
        doc.state = KBDocument.State.AWAITING_APPROVAL if changes else KBDocument.State.FAILED
        doc.error = f"The final document could not be created: {exc}"[:2000]
        doc.save(update_fields=["state", "error", "updated_at"])
        return None


def claim_and_create_next_final(embed: Embed) -> KBDocument | None:
    """Take the oldest document waiting for its final document and create it. Returns the upload."""
    with transaction.atomic():
        doc = (
            KBDocument.objects.select_for_update(skip_locked=True)
            .filter(state=KBDocument.State.BUILDING)
            .order_by("id")
            .first()
        )
        if doc is None:
            return None
        create_final(doc, embed)
    return doc


# ---------- after an audit (NOT USED any more: old audit between different files) ----------


def documents_awaiting_audit() -> list[int]:
    """Called when an audit starts: the new documents this audit will check."""
    return list(KBDocument.objects.filter(state=KBDocument.State.AWAITING_AUDIT).values_list("id", flat=True))


def publish_after_audit(doc_ids: list[int]) -> dict:
    """Called when an audit finished. New documents go live; new versions wait for an auditor.
    Documents uploaded while the audit ran are not in doc_ids: the next audit checks them.
    Sections that conflict with live documents are held by the chat rules (core/chat.py)."""
    docs = KBDocument.objects.filter(id__in=doc_ids, state=KBDocument.State.AWAITING_AUDIT)
    to_approval = docs.filter(replaces__isnull=False).update(state=KBDocument.State.AWAITING_APPROVAL)
    to_live = docs.filter(replaces__isnull=True).update(state=KBDocument.State.LIVE)
    return {"documents_live": to_live, "documents_awaiting_approval": to_approval}


# ---------- auditor decisions on new versions ----------


def _lock_for_review(doc: KBDocument, action: str) -> KBDocument:
    """Read the version again with its row locked, so two auditors cannot decide at the same moment."""
    doc = KBDocument.objects.select_for_update().get(pk=doc.pk)
    if doc.state != KBDocument.State.AWAITING_APPROVAL:
        raise UploadError(f"Only a version awaiting approval can be {action}.")
    return doc


def approve_version(doc: KBDocument, user, choices: dict[int, str]) -> KBDocument:
    """Save the auditor's picks {section change id: "old" / "new"}; the worker then creates the new final
    document. Every modified section needs a pick."""
    with transaction.atomic():
        doc = _lock_for_review(doc, "approved")
        if not doc.section_changes.exists():
            raise UploadError("This version was not compared with the final document. Please upload it again.")

        modified = list(doc.section_changes.filter(change_type=SectionChange.ChangeType.MODIFIED).order_by("position"))
        undecided = [change.heading for change in modified if choices.get(change.id) not in ("old", "new")]
        if undecided:
            raise UploadError(f"Pick the old or the new text for: {', '.join(undecided)}.")
        for change in modified:
            change.choice = choices[change.id]
        SectionChange.objects.bulk_update(modified, ["choice"])

        doc.state = KBDocument.State.BUILDING
        doc.error = ""
        doc.reviewed_by = user
        doc.reviewed_at = timezone.now()
        doc.save(update_fields=["state", "error", "reviewed_by", "reviewed_at", "updated_at"])
    return doc


def reject_version(doc: KBDocument, user) -> KBDocument:
    """The new version is not used; the current final document stays active."""
    with transaction.atomic():
        doc = _lock_for_review(doc, "rejected")
        doc.state = KBDocument.State.REJECTED
        doc.reviewed_by = user
        doc.reviewed_at = timezone.now()
        doc.save(update_fields=["state", "reviewed_by", "reviewed_at", "updated_at"])
    return doc
