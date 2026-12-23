"""seed_kb must never touch uploaded documents. Fake embedder, no AWS calls. Needs the database."""
import pytest
from django.conf import settings
from django.core.management import CommandError, call_command

from audit.models import AuditRun
from kb.models import KBDocument
from kb.services import active_final

DOC_A = "---\ntitle: Refund Policy\nstatus: active\nowner: Customer Support\n---\n# Refund Policy\n\n## India\nRefund within 3 days.\n"
DOC_B = "---\ntitle: Office Wifi\nowner: IT\n---\n# Office Wifi\n\nThe password is on the notice board.\n"


class FakeClient:
    def __init__(self, cfg):
        pass

    def embed(self, text, purpose="document"):
        return [0.1] * settings.EMBED_DIM


@pytest.fixture(autouse=True)
def no_bedrock(monkeypatch, settings, tmp_path_factory):
    settings.UPLOAD_DIR = tmp_path_factory.mktemp("uploads")  # final documents are written here
    monkeypatch.setenv("EMBED_MODEL_ID", "fake-model")
    monkeypatch.setattr("kb.management.commands.seed_kb.get_bedrock_client", FakeClient)


@pytest.fixture
def docs_dir(tmp_path):
    (tmp_path / "refund-policy.md").write_text(DOC_A, encoding="utf-8")
    (tmp_path / "office-wifi.md").write_text(DOC_B, encoding="utf-8")
    return tmp_path


def make_upload() -> KBDocument:
    return KBDocument.objects.create(
        path="uploads/abc-notes.md", title="Notes", content_hash="u",
        source=KBDocument.Source.UPLOAD, state=KBDocument.State.LIVE,
    )


@pytest.mark.django_db
def test_seeded_documents_get_a_final_and_uploads_survive_removal_and_reset(docs_dir):
    upload = make_upload()

    call_command("seed_kb", docs_dir=str(docs_dir), no_audit=True)
    seeded = KBDocument.objects.filter(source=KBDocument.Source.FOLDER)
    assert set(seeded.values_list("path", flat=True)) == {"refund-policy.md", "office-wifi.md"}
    assert set(seeded.values_list("state", flat=True)) == {KBDocument.State.APPROVED}
    finals = KBDocument.objects.filter(source=KBDocument.Source.CONSOLIDATED)
    assert set(finals.values_list("path", "state", "is_active")) == {
        ("final/" + d.doc_id + "__v1.md", KBDocument.State.LIVE, True) for d in seeded
    }

    (docs_dir / "office-wifi.md").unlink()  # removed from the folder -> removed from the KB
    call_command("seed_kb", docs_dir=str(docs_dir), no_audit=True)
    assert not KBDocument.objects.filter(title="Office Wifi").exists()  # its final document is gone too
    assert finals.count() == 1
    assert KBDocument.objects.filter(pk=upload.pk).exists()

    call_command("seed_kb", docs_dir=str(docs_dir), reset=True, no_audit=True)
    assert KBDocument.objects.filter(pk=upload.pk).exists()


@pytest.mark.django_db
def test_seeding_again_changes_nothing_and_never_queues_an_audit(docs_dir):
    call_command("seed_kb", docs_dir=str(docs_dir))
    before = set(KBDocument.objects.values_list("id", "content_hash", "state"))
    (docs_dir / "refund-policy.md").write_text(DOC_A.replace("3 days", "9 days"), encoding="utf-8")
    call_command("seed_kb", docs_dir=str(docs_dir))  # a changed file must go through an auditor
    assert set(KBDocument.objects.values_list("id", "content_hash", "state")) == before
    assert AuditRun.objects.count() == 0


@pytest.mark.django_db
def test_a_document_seeded_before_finals_existed_gets_one(docs_dir):
    call_command("seed_kb", docs_dir=str(docs_dir))
    KBDocument.objects.filter(source=KBDocument.Source.CONSOLIDATED).delete()
    KBDocument.objects.update(state=KBDocument.State.LIVE, is_active=True)  # how old seeded rows look
    call_command("seed_kb", docs_dir=str(docs_dir))
    for doc in KBDocument.objects.filter(source=KBDocument.Source.FOLDER):
        assert doc.state == KBDocument.State.APPROVED and not doc.is_active
        assert active_final(doc.logical_document) is not None


@pytest.mark.django_db
def test_owner_is_the_department_and_is_required(docs_dir):
    call_command("seed_kb", docs_dir=str(docs_dir), no_audit=True)
    assert KBDocument.objects.get(path="office-wifi.md").logical_document.department == "IT"

    (docs_dir / "no-owner.md").write_text("---\ntitle: No Owner\n---\n# No Owner\n\nText.\n", encoding="utf-8")
    with pytest.raises(CommandError, match="no-owner.md has no owner"):
        call_command("seed_kb", docs_dir=str(docs_dir), no_audit=True)
