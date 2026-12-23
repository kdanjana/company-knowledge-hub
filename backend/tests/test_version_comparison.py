"""V2 is compared with the active final document, section by section. No AWS calls. Needs the database."""
import json
from types import SimpleNamespace

import pytest
from django.conf import settings as django_settings

from accounts.roles import EMPLOYEE
from core.chunking import build_consolidated_document, compare_sections, duplicate_sections, extract_markdown_sections
from core.judge import judge_section_change
from core.version_comparison import AI_CHECK_FAILED, claim_and_compare_next
from kb.models import KBDocument
from kb.services import (
    UploadError,
    UploadFields,
    active_final,
    claim_and_create_next_final,
    claim_and_process_next,
    save_upload,
)
from tests.test_permissions import make_user

V1 = """# Login Policy

## 1. Passwords
At least 12 characters.

## 2. Lockout
Locked after 5 attempts.

## 3. Support
Ask the IT desk.
"""
V2 = """# Login Policy

## 1. Passwords
At least 14 characters.

## 2. Password Reset
Done within 2 hours.

## 3. Support
Ask the IT desk.
"""


class Tool:
    """A prepared answer in which the agent asks for a tool."""

    def __init__(self, name, **args):
        self.name, self.args = name, args


def word_vector(text: str) -> list[float]:
    """A tiny stand-in for Titan: texts about 'period' point one way, all others another way."""
    vector = [0.0] * django_settings.EMBED_DIM
    vector[0 if "period" in text.lower() else 1] = 1.0
    return vector


class FakeClaude:
    """Gives the prepared answers in order (the last one again if asked more often) and records the questions."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.questions: list[str] = []

    def converse(self, messages, system=None, max_tokens=0, **kwargs):
        block = messages[-1]["content"][0]
        self.questions.append(block["text"] if "text" in block else block["toolResult"]["content"][0]["text"])
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        usage = {"input_tokens": 10, "output_tokens": 5, "latency_ms": 1}
        if isinstance(answer, Tool):
            block = {"toolUse": {"toolUseId": "t1", "name": answer.name, "input": answer.args}}
            return SimpleNamespace(text="", content=[block], stop_reason="tool_use", **usage)
        text = answer if isinstance(answer, str) else json.dumps(answer)
        return SimpleNamespace(text=text, content=[{"text": text}], stop_reason="end_turn", **usage)

    def embed(self, text):
        return word_vector(text)


CONTRADICTION = {
    "label": "contradiction", "quote_old": "12 characters", "quote_new": "14 characters",
    "reason": "The minimum length goes from 12 to 14 characters.",
}


def types(old: str, new: str) -> list[tuple[str, str]]:
    changes = compare_sections(extract_markdown_sections(old), extract_markdown_sections(new))
    return [(c["heading"], c["change_type"]) for c in changes]


# ---------- comparing text (no database) ----------


def test_every_kind_of_change():
    assert types(V1, V2) == [
        ("Login Policy", "unchanged"),
        ("1. Passwords", "modified"),
        ("2. Password Reset", "added"),
        ("3. Support", "unchanged"),
        ("2. Lockout", "missing"),
    ]


def test_a_new_document_title_is_not_a_second_title():
    new = V1.replace("# Login Policy", "# Login and Access Policy")
    changes = compare_sections(extract_markdown_sections(V1), extract_markdown_sections(new))
    assert {c["change_type"] for c in changes} == {"unchanged"}
    final = build_consolidated_document(
        [{**c, "old_text": c["old_content"], "new_text": c["new_content"], "choice": ""} for c in changes]
    )
    assert final.startswith("# Login and Access Policy\n") and "# Login Policy" not in final


def test_sub_headings_and_code_blocks_stay_inside_their_section():
    body = "### Note\nRead this.\n\n## Setup\n### Linux\nRun:\n```\n# a comment\n## another\n```\n## Next\nText."
    sections = extract_markdown_sections(body)
    assert [s["heading"] for s in sections] == ["Introduction", "Setup", "Next"]
    assert sections[0]["content"] == "### Note\nRead this."
    assert "### Linux" in sections[1]["content"] and "## another" in sections[1]["content"]


def test_repeated_section_names_are_found():
    assert duplicate_sections(extract_markdown_sections("## 1. Scope\na\n## 2. Scope\nb\n## Other\nc")) == ["2. Scope"]
    assert duplicate_sections(extract_markdown_sections(V1)) == []


# ---------- what a change means (fake Claude) ----------

OLD_TEXT, NEW_TEXT = "At least 12 characters.", "At least 14 characters."


def test_contradiction_with_real_quotes_is_accepted():
    claude = FakeClaude(CONTRADICTION)
    verdict = judge_section_change(claude, "1. Passwords", OLD_TEXT, NEW_TEXT)
    assert (verdict.label, verdict.reason, verdict.grounded) == ("contradiction", CONTRADICTION["reason"], True)
    assert OLD_TEXT in claude.questions[0] and NEW_TEXT in claude.questions[0]


@pytest.mark.parametrize("label", ["same_meaning", "unsure"])
def test_other_labels_need_no_quotes(label):
    verdict = judge_section_change(FakeClaude({"label": label, "reason": "Only reworded."}), "x", OLD_TEXT, NEW_TEXT)
    assert verdict.label == label and verdict.grounded


def test_an_added_rule_has_only_a_new_quote():
    answer = {"label": "contradiction", "quote_old": "", "quote_new": "one symbol", "reason": "A symbol is now required."}
    verdict = judge_section_change(FakeClaude(answer), "x", OLD_TEXT, "At least 12 characters and one symbol.")
    assert verdict.label == "contradiction"


def test_an_invented_quote_is_asked_again():
    claude = FakeClaude({**CONTRADICTION, "quote_old": "8 characters"}, CONTRADICTION)
    assert judge_section_change(claude, "x", OLD_TEXT, NEW_TEXT).label == "contradiction"
    assert len(claude.questions) == 2 and "quote_old is not an exact copy" in claude.questions[1]


@pytest.mark.parametrize(
    "bad",
    [
        {**CONTRADICTION, "quote_new": "99 characters"},
        {**CONTRADICTION, "quote_old": "", "quote_new": ""},
        {**CONTRADICTION, "label": "duplicate"},
        {**CONTRADICTION, "reason": ""},
        "not json",
    ],
)
def test_two_bad_answers_become_unsure(bad):
    claude = FakeClaude(bad)
    verdict = judge_section_change(claude, "x", OLD_TEXT, NEW_TEXT)
    assert verdict.label == "unsure" and not verdict.grounded
    assert len(claude.questions) == 2


# ---------- the whole step ----------


def embed(text: str) -> list[float]:
    return [0.1] * django_settings.EMBED_DIM


def broken_embed(text: str) -> list[float]:
    raise RuntimeError("Bedrock is throttling")


@pytest.fixture(autouse=True)
def upload_dir(settings, tmp_path):
    settings.UPLOAD_DIR = tmp_path


@pytest.fixture
def user():
    return make_user("emp", EMPLOYEE, "IT")


def upload_v1(user, text=V1):
    fields = UploadFields(title="Login Policy", doc_id="login-policy", status="active", owner="IT")
    return save_upload(user, "v1.md", text.encode(), fields)


@pytest.fixture
def final(user):
    v1 = upload_v1(user)
    claim_and_process_next(embed)
    claim_and_create_next_final(embed)
    return active_final(v1.logical_document)


def upload_version(user, final, text=V2):
    return save_upload(user, "next.md", text.encode(), UploadFields(status="active", replaces_id=final.id))


@pytest.mark.django_db
def test_v2_is_compared_saved_and_waits_for_the_auditor(user, final):
    v2 = upload_version(user, final)
    claim_and_process_next(embed)
    claude = FakeClaude(CONTRADICTION)
    assert claim_and_compare_next(lambda: claude).id == v2.id
    v2.refresh_from_db()
    assert v2.state == KBDocument.State.AWAITING_APPROVAL
    rows = list(v2.section_changes.values_list("position", "heading", "level", "change_type", "old_text", "new_text", "choice"))
    assert rows == [
        (0, "Login Policy", 1, "unchanged", "", "", ""),
        (1, "1. Passwords", 2, "modified", "At least 12 characters.", "At least 14 characters.", ""),
        (2, "2. Password Reset", 2, "added", "", "Done within 2 hours.", ""),
        (3, "3. Support", 2, "unchanged", "Ask the IT desk.", "Ask the IT desk.", ""),
        (4, "2. Lockout", 2, "missing", "Locked after 5 attempts.", "", ""),
    ]
    assert active_final(v2.logical_document).id == final.id  # the chat keeps using it
    assert claim_and_compare_next(lambda: claude) is None

    # Only the modified section was sent to Claude, and only that one has an explanation.
    assert len(claude.questions) == 1 and "1. Passwords" in claude.questions[0]
    explained = v2.section_changes.exclude(ai_reason="")
    assert list(explained.values_list("heading", "ai_label", "ai_reason", "checked_by")) == [
        ("1. Passwords", "contradiction", CONTRADICTION["reason"], "judge")
    ]


@pytest.mark.django_db
def test_the_auditor_still_gets_the_version_when_claude_fails(user, final):
    v2 = upload_version(user, final)
    claim_and_process_next(embed)
    claim_and_compare_next(lambda: FakeClaude(RuntimeError("Bedrock is throttling")))
    v2.refresh_from_db()
    assert v2.state == KBDocument.State.AWAITING_APPROVAL
    change = v2.section_changes.get(change_type="modified")
    assert (change.ai_label, change.ai_reason, change.checked_by) == ("", AI_CHECK_FAILED, "")


@pytest.mark.django_db
def test_only_one_version_can_be_in_review(user, final):
    v2 = upload_version(user, final)
    for state in (KBDocument.State.PROCESSING, KBDocument.State.AWAITING_AUDIT, KBDocument.State.AWAITING_APPROVAL, KBDocument.State.BUILDING):
        KBDocument.objects.filter(pk=v2.pk).update(state=state)
        with pytest.raises(UploadError, match="Version 2 .* still being processed or reviewed"):
            upload_version(user, final, V2.replace("14", "16"))
    KBDocument.objects.filter(pk=v2.pk).update(state=KBDocument.State.REJECTED)
    assert upload_version(user, final, V2.replace("14", "16")).version == "3"


@pytest.mark.django_db
def test_a_file_with_repeated_section_names_is_refused(user):
    with pytest.raises(UploadError, match="same name: 2. Passwords"):
        upload_v1(user, V1.replace("2. Lockout", "2. Passwords"))
    assert KBDocument.objects.count() == 0


@pytest.mark.django_db
def test_a_failed_first_upload_can_be_uploaded_again_with_the_same_id(user):
    first = upload_v1(user)
    claim_and_process_next(broken_embed)
    first.refresh_from_db()
    assert first.state == KBDocument.State.FAILED

    second = upload_v1(user)
    assert second.path == "uploads/login-policy__v2.md"
    assert second.logical_document_id == first.logical_document_id
    claim_and_process_next(embed)
    claim_and_create_next_final(embed)
    assert active_final(second.logical_document).version == "2"


@pytest.mark.django_db
def test_without_a_final_document_the_version_fails_with_a_reason(user, final):
    v2 = upload_version(user, final)
    claim_and_process_next(embed)
    KBDocument.objects.filter(pk=final.pk).update(is_active=False)
    claim_and_compare_next(lambda: FakeClaude(CONTRADICTION))
    v2.refresh_from_db()
    assert v2.state == KBDocument.State.FAILED and "no active final document" in v2.error


# ---------- the LangGraph agent for unsure changes ----------

PERIOD_V1 = """# Login Policy

## 1. Definitions
The standard period is 24 hours.

## 2. Temporary Passwords
They expire after the standard period.

## 3. Support
Ask the IT desk.
"""
PERIOD_V2 = PERIOD_V1.replace("after the standard period", "after 12 hours")
UNSURE = {"label": "unsure", "reason": "The text does not say how long the standard period is."}
FOUND = {
    "label": "contradiction", "quote_old": "standard period", "quote_new": "12 hours",
    "reason": "The standard period is 24 hours (section Definitions); the new text says 12 hours.",
}


def explained_by(user, claude):
    """Upload PERIOD_V1 and PERIOD_V2, compare them, and return the one modified section."""
    v1 = upload_v1(user, PERIOD_V1)
    claim_and_process_next(word_vector)
    claim_and_create_next_final(word_vector)
    v2 = upload_version(user, active_final(v1.logical_document), PERIOD_V2)
    claim_and_process_next(word_vector)
    claim_and_compare_next(lambda: claude)
    v2.refresh_from_db()
    assert v2.state == KBDocument.State.AWAITING_APPROVAL, v2.error
    change = v2.section_changes.get(change_type="modified")
    return change.ai_label, change.ai_reason, change.checked_by


@pytest.mark.django_db
def test_the_agent_reads_another_section_and_decides(user):
    claude = FakeClaude(UNSURE, Tool("list_sections", version="old"), Tool("read_section", version="old", heading="Definitions"), FOUND)
    assert explained_by(user, claude) == ("contradiction", FOUND["reason"], "agent")
    assert UNSURE["reason"] in claude.questions[1]  # the agent knows why the first check was unsure
    assert "1. Definitions" in claude.questions[2]
    assert "The standard period is 24 hours." in claude.questions[3]


@pytest.mark.django_db
def test_the_agent_can_search_by_meaning(user):
    claude = FakeClaude(UNSURE, Tool("search_sections", version="old", query="how long is the standard period"), FOUND)
    assert explained_by(user, claude)[2] == "agent"
    sections = [r["section"] for r in json.loads(claude.questions[2])["results"]]
    assert "Login Policy > 3. Support" == sections[-1]  # the unrelated passage comes last
    assert "Login Policy > 1. Definitions" in sections[:2]


@pytest.mark.django_db
def test_the_agent_stops_at_the_tool_limit(user, monkeypatch):
    monkeypatch.setenv("INVESTIGATOR_MAX_STEPS", "2")
    claude = FakeClaude(UNSURE, Tool("list_sections", version="old"))  # asks for a tool forever
    assert explained_by(user, claude) == ("unsure", UNSURE["reason"], "judge")
    assert any("Tool limit reached" in q for q in claude.questions)
    assert len(claude.questions) < 8


@pytest.mark.django_db
def test_the_agent_may_stay_unsure(user):
    still = {"label": "unsure", "reason": "No section defines the standard period."}
    assert explained_by(user, FakeClaude(UNSURE, still)) == ("unsure", still["reason"], "agent")


@pytest.mark.django_db
@pytest.mark.parametrize("bad", [RuntimeError("no tool use"), {**FOUND, "quote_new": "99 hours"}])
def test_the_first_answer_is_kept_when_the_agent_fails(user, bad):
    assert explained_by(user, FakeClaude(UNSURE, bad)) == ("unsure", UNSURE["reason"], "judge")


@pytest.mark.django_db
def test_a_wrong_tool_call_gets_an_error_and_the_agent_goes_on(user):
    claude = FakeClaude(UNSURE, Tool("read_section", version="old", heading="Nope"), Tool("read_section", version="x", heading="y"), FOUND)
    assert explained_by(user, claude)[0] == "contradiction"
    assert "No section with that name" in claude.questions[2] and "must be 'old' or 'new'" in claude.questions[3]
