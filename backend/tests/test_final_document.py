"""V1 becomes the first final document. Fake embedder, no AWS calls. Needs the database."""
import pytest
from django.conf import settings as django_settings
from django.core.management import call_command

from accounts.roles import EMPLOYEE
from kb.models import KBDocument
from kb.services import (
    UploadError,
    UploadFields,
    active_final,
    claim_and_create_next_final,
    claim_and_process_next,
    read_original,
    resolve_name,
    save_upload,
)
from tests.test_permissions import make_user

DOC = b"""# Login Policy

## 1. Passwords
At least 12 characters.

## 2. Lockout
Locked after 5 attempts.
"""


class Embedder:
    def __init__(self):
        self.calls = 0

    def __call__(self, text: str) -> list[float]:
        self.calls += 1
        return [0.1] * django_settings.EMBED_DIM


def broken_embed(text: str) -> list[float]:
    raise RuntimeError("Bedrock is throttling")


@pytest.fixture(autouse=True)
def upload_dir(settings, tmp_path):
    settings.UPLOAD_DIR = tmp_path
    return tmp_path


@pytest.fixture
def user():
    return make_user("emp", EMPLOYEE, "IT")


@pytest.fixture
def v1(user):
    fields = UploadFields(title="Login Policy", doc_id="login-policy", status="active", owner="IT")
    return save_upload(user, "login.md", DOC, fields)


@pytest.mark.django_db
def test_v1_becomes_the_active_final_and_reuses_its_embeddings(v1):
    embed = Embedder()
    claim_and_process_next(embed)
    assert embed.calls == 2
    assert claim_and_create_next_final(embed).id == v1.id
    assert embed.calls == 2  # nothing embedded twice

    v1.refresh_from_db()
    final = active_final(v1.logical_document)
    assert (v1.state, v1.is_active) == (KBDocument.State.APPROVED, False)
    assert (final.path, final.state, final.version) == ("final/login-policy__v1.md", KBDocument.State.LIVE, "1")
    assert final.departments == ["IT"]  # same access as the upload
    assert list(final.chunks.values_list("heading_path", "text")) == list(v1.chunks.values_list("heading_path", "text"))
    assert "At least 12 characters." in read_original(final)
    assert read_original(v1) == DOC.decode()  # the original is untouched
    assert claim_and_create_next_final(embed) is None


@pytest.mark.django_db
def test_a_new_version_is_made_for_the_final_not_for_the_upload(v1, user):
    embed = Embedder()
    claim_and_process_next(embed)
    claim_and_create_next_final(embed)
    v1.refresh_from_db()
    final = active_final(v1.logical_document)

    assert resolve_name(user, "", final.id).path == "uploads/login-policy__v2.md"
    with pytest.raises(UploadError, match="Only a live document"):
        resolve_name(user, "", v1.id)


@pytest.mark.django_db
def test_a_new_version_waits_and_the_final_stays_active(v1, user):
    embed = Embedder()
    claim_and_process_next(embed)
    claim_and_create_next_final(embed)
    final = active_final(v1.logical_document)
    v2 = save_upload(user, "v2.md", DOC.replace(b"12", b"14"), UploadFields(status="active", replaces_id=final.id))
    claim_and_process_next(embed)

    v2.refresh_from_db()
    assert v2.state == KBDocument.State.AWAITING_AUDIT
    assert claim_and_create_next_final(embed) is None
    assert active_final(v1.logical_document).id == final.id


@pytest.mark.django_db
def test_when_the_final_cannot_be_created_nothing_is_left_behind(v1, upload_dir):
    claim_and_process_next(Embedder())
    v1.chunks.all().delete()  # so the text must be embedded again
    claim_and_create_next_final(broken_embed)
    v1.refresh_from_db()
    assert v1.state == KBDocument.State.FAILED and "throttling" in v1.error
    assert active_final(v1.logical_document) is None
    assert len(list(upload_dir.iterdir())) == 1  # only the upload


@pytest.mark.django_db
def test_the_worker_does_both_jobs(v1, monkeypatch):
    embed = Embedder()
    monkeypatch.setattr("audit.management.commands.run_worker.Command._embed", lambda self, text: embed(text))
    call_command("run_worker", once=True)
    call_command("run_worker", once=True)
    assert active_final(v1.logical_document) is not None
