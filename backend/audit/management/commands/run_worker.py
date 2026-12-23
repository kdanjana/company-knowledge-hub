"""Background worker. Each loop:
  1. process one uploaded document (chunk + embed)
  2. otherwise compare one new version with its final document, section by section (Claude explains the
     modified sections)
  3. otherwise create one final document (a first version, or a version an auditor approved)

The old audit between different files is switched off (commented out below): the project now compares
versions of the same file.

Postgres is used as the queue. `select_for_update(skip_locked=True)` locks the row being taken,
so two workers can never pick the same document.
"""
import time

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from audit.models import AuditRun
from audit.services import execute_run  # , queue_audit
from core.bedrock_client import BedrockClient, get_bedrock_client
from core.config import load_config
from core.version_comparison import claim_and_compare_next
from kb.models import KBDocument
from kb.services import claim_and_create_next_final, claim_and_process_next


class Command(BaseCommand):
    help = "Process uploaded documents and create final documents."

    def add_arguments(self, parser):
        parser.add_argument("--poll-seconds", type=float, default=3.0)
        parser.add_argument("--once", action="store_true", help="Do at most one job, then exit.")

    def handle(self, *args, **options):

        print("************* inside the run worker hande func")
        self.stdout.write("Worker started. Waiting for uploads (Ctrl+C to stop)...")
        self._client = None
        while True:
            did_work = self._process_one_document() or self._compare_one_version() or self._create_one_final()
            # Old audit between different files (not used any more):
            # did_work = did_work or self._run_one_audit()
            if options["once"]:
                if not did_work:
                    self.stdout.write("Nothing to do.")
                return
            if not did_work:
                time.sleep(options["poll_seconds"])

    # --- uploaded documents ---

    def _bedrock(self) -> BedrockClient:
        """The Bedrock client (embeddings and Claude), created on first use."""
        if self._client is None:
            cfg = load_config()
            cfg.require_bedrock()  # both model IDs must be set in .env
            # self._client = BedrockClient(cfg)
            self._client = get_bedrock_client(cfg)
        return self._client

    def _embed(self, text: str) -> list[float]:
        return self._bedrock().embed(text)

    def _process_one_document(self) -> bool:
        print("**************** inside pricess one doc")
        doc = claim_and_process_next(self._embed)
        if doc is None:
            return False
        if doc.state == KBDocument.State.FAILED:
            self.stdout.write(f"Document {doc.id} ({doc.original_name}) failed: {doc.error}")
        else:
            # Old audit between different files (not used any more):
            # run = queue_audit()
            # queued = f"audit run {run.id} queued" if run else "an audit is already queued"
            self.stdout.write(f"Document {doc.id} ({doc.original_name}) processed; now: {doc.state}.")
        return True

    # --- new versions ---

    def _compare_one_version(self) -> bool:
        doc = claim_and_compare_next(self._bedrock)
        if doc is None:
            return False
        if doc.state == KBDocument.State.FAILED:
            self.stdout.write(f"Document {doc.id} ({doc.path}): {doc.error}")
        else:
            modified = doc.section_changes.filter(change_type="modified").count()
            self.stdout.write(f"Document {doc.id} ({doc.path}): compared, {modified} modified sections; waiting for an auditor.")
        return True

    # --- final documents ---

    def _create_one_final(self) -> bool:
        doc = claim_and_create_next_final(self._embed)
        if doc is None:
            return False
        if doc.state != KBDocument.State.APPROVED:  # failed, or back to the auditor
            self.stdout.write(f"Document {doc.id} ({doc.path}): {doc.error}")
        else:
            self.stdout.write(f"Document {doc.id} ({doc.path}): final document created.")
        return True

    # --- audit runs (not used any more) ---

    def _run_one_audit(self) -> bool:
        print("****************** inside run one audit func")
        run = self._claim_next_run()
        if run is None:
            return False
        self.stdout.write(f"Picked run {run.id}")
        execute_run(run, log=self.stdout.write)
        run.refresh_from_db()
        self.stdout.write(f"Run {run.id} finished with status: {run.status}")
        return True

    def _claim_next_run(self):
        print("**************** inside claim next run func")
        with transaction.atomic():
            run = (
                AuditRun.objects.select_for_update(skip_locked=True)
                .filter(status=AuditRun.Status.QUEUED)
                .order_by("id")
                .first()
            )
            if run is None:
                return None
            run.status = AuditRun.Status.RUNNING
            run.started_at = timezone.now()
            run.save(update_fields=["status", "started_at"])
            return run
