
"""Seed the QuickBite documents into the company knowledge base.

- Creates one KBLogicalDocument per seeded document.
- Links each KBDocument to its logical document.
- Creates chunks and embeddings, then the final document (the one the chat uses).
- Skips unchanged files.
- Does not touch a changed file that already has a final document: changes must be uploaded as a new
  version, so an auditor can decide.
- Removes deleted seeded documents (and their final), unless versions of them were uploaded.
- Never modifies UI/API uploaded documents.
"""

from pathlib import Path
from hashlib import sha256 as hashlib_sha256

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils.text import slugify

# from audit.services import queue_audit  # old audit between different files (not used any more)
from core.bedrock_client import get_bedrock_client
from core.chunking import chunk_markdown, duplicate_sections, extract_markdown_sections, parse_document, sha256
from core.config import load_config
from kb.models import KBChunk, KBDocument, KBLogicalDocument
from kb.services import active_final, create_final


def _delete_seeded(folder_docs) -> int:
    """Delete seeded documents together with their final documents. Documents with uploaded versions are kept."""
    logical_ids = set(folder_docs.values_list("logical_document_id", flat=True)) - {None}
    uploaded = set(
        KBDocument.objects.filter(logical_document_id__in=logical_ids, source=KBDocument.Source.UPLOAD)
        .values_list("logical_document_id", flat=True)
    )
    finals = KBDocument.objects.filter(
        logical_document_id__in=logical_ids - uploaded, source=KBDocument.Source.CONSOLIDATED
    )
    files = list(finals.values_list("file_path", flat=True))
    removed = finals.delete()[0] + folder_docs.exclude(logical_document_id__in=uploaded).delete()[0]
    for name in files:
        (Path(settings.UPLOAD_DIR) / name).unlink(missing_ok=True)
    return removed


def _departments(value) -> list[str]:
    """Front-matter departments. An empty result ('all') means everyone."""
    if not value:
        return []

    items = [value] if isinstance(value, str) else list(value)
    names = [str(item).strip() for item in items if str(item).strip()]

    return [] if any(name.lower() == "all" for name in names) else names


def _logical_doc_id(meta: dict, file: Path) -> str:
    """Return a stable ID for the logical document."""

    # Prefer an explicitly supplied ID.
    supplied_id = str(meta.get("doc_id") or "").strip()

    if supplied_id:
        return supplied_id

    # Otherwise, derive a stable ID from the filename.
    filename_slug = slugify(file.stem)[:35] or "document"
    filename_hash = hashlib_sha256(file.name.encode("utf-8")).hexdigest()[:8]

    return f"seed-{filename_slug}-{filename_hash}"


class Command(BaseCommand):
    help = "Chunk + embed the QuickBite docs into the simulated company knowledge base."

    def add_arguments(self, parser):
        parser.add_argument(
            "--docs-dir",
            default=str(settings.DATA_DIR / "quickbite_docs"),
        )
        parser.add_argument(
            "--reset",
            action="store_true",
            help="Delete all seeded folder documents first and rebuild them. Uploads are kept.",
        )
        parser.add_argument(
            "--no-audit",
            action="store_true",
            help="Not used any more (no audit is queued).",
        )

    def handle(self, *args, **options):
        cfg = load_config()

        if not cfg.embed_model_id:
            raise CommandError(
                "EMBED_MODEL_ID is missing in .env (see README step 3)."
            )

        client = get_bedrock_client(cfg)

        docs_dir = Path(options["docs_dir"])
        files = sorted(docs_dir.glob("*.md"))

        if not files:
            raise CommandError(f"No .md files found in {docs_dir}")

        folder_docs = KBDocument.objects.filter(
            source=KBDocument.Source.FOLDER
        )

        if options["reset"]:
            _delete_seeded(folder_docs)
            self.stdout.write("Seeded documents cleared (uploads kept).")

        seen = set()
        created = 0
        updated = 0
        skipped = 0
        embedded = 0
        finals = 0

        for file in files:
            raw = file.read_text(encoding="utf-8")
            seen.add(file.name)

            file_hash = sha256(raw)

            meta, body = parse_document(raw)

            title = str(meta.get("title") or file.stem)

            logical_id = _logical_doc_id(meta, file)
            department = str(meta.get("owner") or "").strip()
            if not department:
                raise CommandError(f"{file.name} has no owner. Add 'owner' to the block at the top of the file.")
            # Who can use it in chat. Without a 'departments' line: only the owner's department.
            departments = _departments(meta.get("departments")) if meta.get("departments") else [department]

            # Find or create the parent logical document.
            logical_doc, logical_created = KBLogicalDocument.objects.get_or_create(
                doc_id=logical_id,
                defaults={
                    "title": title,
                    "department": department,
                },
            )

            # Keep the logical document's descriptive information current.
            logical_doc.title = title
            logical_doc.department = department
            logical_doc.save(update_fields=["title", "department"])

            existing = folder_docs.filter(path=file.name).first()
            final = active_final(logical_doc)

            # A path belonging to an uploaded document must not be overwritten.
            if existing is None and KBDocument.objects.filter(path=file.name).exists():
                raise CommandError(
                    f"'{file.name}' already exists as a document that was not seeded from this folder."
                )

            # Ensure older seeded records also have their logical relationship.
            if existing and existing.content_hash == file_hash:
                if existing.logical_document_id != logical_doc.id:
                    existing.logical_document = logical_doc
                    existing.doc_id = logical_id
                    existing.save(
                        update_fields=["logical_document", "doc_id"]
                    )

                # Seeded before final documents existed: create its final document now.
                if final is None:
                    self._create_final(existing, client)
                    finals += 1
                    self.stdout.write(f"  {file.name}: unchanged, final document created")
                    continue

                skipped += 1
                self.stdout.write(f"  {file.name}: unchanged")
                continue

            if final is not None:
                skipped += 1
                self.stdout.write(
                    self.style.WARNING(f"  {file.name}: skipped, it already has a final document. Upload it as a new version instead.")
                )
                continue

            repeated = duplicate_sections(extract_markdown_sections(body))
            if repeated:
                raise CommandError(f"{file.name}: two sections have the same name: {', '.join(repeated)}.")

            # Chunk and embed the document.
            chunks = chunk_markdown(body, default_title=title)

            vectors = [
                client.embed(chunk.embed_text())
                for chunk in chunks
            ]

            embedded += len(vectors)

            with transaction.atomic():
                if existing:
                    doc = existing
                    updated += 1

                    # Replace the old chunks, not the document record.
                    doc.chunks.all().delete()

                else:
                    doc = KBDocument(
                        path=file.name,
                        source=KBDocument.Source.FOLDER,
                    )
                    created += 1

                doc.logical_document = logical_doc
                doc.doc_id = logical_id
                doc.title = title
                doc.version = str(meta.get("version") or "")
                # doc.effective_date = parse_date(meta.get("effective_date"))
                doc.status = str(meta.get("status") or "")
                doc.owner = str(meta.get("owner") or "")
       
                doc.audience = str(meta.get("audience") or "")
                doc.departments = departments
                doc.metadata = {k: str(v) for k, v in meta.items()}
                doc.content_hash = file_hash
                doc.source = KBDocument.Source.FOLDER
                doc.state = KBDocument.State.BUILDING
                doc.is_active = False  # only the final document is active
                doc.file_path = str(file.resolve())

                doc.save()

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
                self._create_final(doc, client)
                finals += 1

            self.stdout.write(
                f"  {file.name}: {len(chunks)} chunks"
            )

        # Remove seeded documents whose source files no longer exist.
        removed = _delete_seeded(folder_docs.exclude(path__in=seen))

        # Remove logical documents that no longer have any associated records.
        KBLogicalDocument.objects.filter(
            documents__isnull=True
        ).delete()

        self.stdout.write(
            self.style.SUCCESS(
                f"Done. New: {created}, updated: {updated}, "
                f"unchanged: {skipped}, removed objects: {removed}, "
                f"embeddings created: {embedded}, final documents created: {finals}, "
                f"total chunks in KB: {KBChunk.objects.count()}"
            )
        )

        # Old audit between different files (not used any more):
        # changed = created or updated or removed or options["reset"]
        # if changed and not options["no_audit"]:
        #     run = queue_audit()
        #     self.stdout.write(
        #         f"Audit queued (run {run.id})."
        #         if run
        #         else "An audit is already queued; it will include these changes."
        #     )

    def _create_final(self, doc: KBDocument, client) -> None:
        """One transaction, so the worker never sees the document half-way and builds it a second time."""
        with transaction.atomic():
            doc.state = KBDocument.State.BUILDING
            doc.save(update_fields=["state", "updated_at"])
            if create_final(doc, client.embed) is None:
                raise CommandError(f"{doc.path}: {doc.error}")
