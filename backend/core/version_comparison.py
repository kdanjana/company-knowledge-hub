"""Compare a new version of a document with its active final document, section by section (worker).

A new version waits in AWAITING_AUDIT after it was processed. Here it is compared, every section is saved as a
SectionChange, and the version goes to AWAITING_APPROVAL for the auditor. The final document stays active.

Code finds WHICH sections changed. Claude then explains WHAT each modified section means (contradiction or only
reworded), so the auditor can decide. When Claude is unsure, a LangGraph agent looks for the missing information in
the other sections of both versions. If the AI check fails, the auditor still gets the version, without it.
"""
from __future__ import annotations

import logging
from typing import Any, Callable

from django.db import transaction
from pgvector.django import CosineDistance

from core.chunking import compare_sections, extract_markdown_sections, parse_document
from core.config import load_config
from core.investigator import investigate_change, make_change_tool_runner
from core.judge import judge_section_change
from kb.models import KBDocument, SectionChange
from kb.services import UploadError, active_final, read_original

logger = logging.getLogger(__name__)

GetLLM = Callable[[], Any]  # returns the Bedrock client; only called when a section was modified
AI_CHECK_FAILED = "The AI check could not run. Please compare the two texts yourself."


def _sections(doc: KBDocument) -> list[dict]:
    _, body = parse_document(read_original(doc))
    return extract_markdown_sections(body)


def _final_of(new_doc: KBDocument) -> KBDocument:
    final = active_final(new_doc.logical_document) if new_doc.logical_document else None
    if final is None:
        raise UploadError("There is no active final document to compare this version with.")
    return final


def _tool_runner(final: KBDocument, new_doc: KBDocument, old_sections: list[dict], new_sections: list[dict], get_llm: GetLLM):
    """The agent's tools. They can only read these two versions of the document."""
    docs = {"old": final, "new": new_doc}

    def search(version: str, query: str) -> list[dict]:
        vector = get_llm().embed(query)
        with transaction.atomic():  # a failed query must not break the transaction of the worker
            chunks = list(docs[version].chunks.annotate(distance=CosineDistance("embedding", vector)).defer("embedding"))
        # Sorted here, not in SQL: exact for one document (the vector index is approximate across all documents).
        chunks.sort(key=lambda c: c.distance)
        return [{"section": c.heading_path, "text": c.text} for c in chunks[:3]]

    return make_change_tool_runner(old_sections, new_sections, search)


def explain_change(change: dict, get_llm: GetLLM, run_tool) -> dict:
    """The AI fields of one section. Only modified sections are sent to Claude."""
    if change["change_type"] != SectionChange.ChangeType.MODIFIED:
        return {}
    texts = (change["heading"], change["old_content"], change["new_content"])
    try:
        verdict = judge_section_change(get_llm(), *texts)
    except Exception:  # e.g. Bedrock is throttling: the auditor can still decide without the explanation
        logger.exception("AI check of a section failed", extra={"fields": {"heading": change["heading"]}})
        return {"ai_reason": AI_CHECK_FAILED}
    explanation = {"ai_label": verdict.label, "ai_reason": verdict.reason, "checked_by": SectionChange.CheckedBy.JUDGE}
    if verdict.label != "unsure":
        return explanation

    # Unsure: let the agent look for the missing information. Without a valid answer the judge's one is kept.
    try:
        result = investigate_change(
            get_llm(), run_tool, *texts, judge_reason=verdict.reason, max_steps=load_config().investigator_max_steps
        )
    except Exception:
        logger.exception("agent check of a section failed", extra={"fields": {"heading": change["heading"]}})
        return explanation
    if not result.grounded:
        return explanation
    return {
        "ai_label": result.final["label"],
        "ai_reason": result.final["reason"],
        "checked_by": SectionChange.CheckedBy.AGENT,
    }


def save_section_changes(doc: KBDocument, get_llm: GetLLM) -> None:
    """Compare, explain, save the changes and hand the version to the auditor. Any error -> FAILED with the reason."""
    try:
        final = _final_of(doc)
        old_sections, new_sections = _sections(final), _sections(doc)
        changes = compare_sections(old_sections, new_sections)
        run_tool = _tool_runner(final, doc, old_sections, new_sections, get_llm)
        # Claude calls happen before any write.
        explanations = [explain_change(change, get_llm, run_tool) for change in changes]
        with transaction.atomic():
            doc.section_changes.all().delete()  # in case an earlier attempt left something behind
            SectionChange.objects.bulk_create(
                [
                    SectionChange(
                        document=doc,
                        position=position,
                        heading=change["heading"],
                        level=change["level"],
                        change_type=change["change_type"],
                        old_text=change["old_content"] or "",
                        new_text=change["new_content"] or "",
                        **explanation,
                    )
                    for position, (change, explanation) in enumerate(zip(changes, explanations))
                ]
            )
            doc.state = KBDocument.State.AWAITING_APPROVAL
            doc.error = ""
            doc.save(update_fields=["state", "error", "updated_at"])
    except Exception as exc:
        doc.state = KBDocument.State.FAILED
        doc.error = f"The version could not be compared: {exc}"[:2000]
        doc.save(update_fields=["state", "error", "updated_at"])


def claim_and_compare_next(get_llm: GetLLM) -> KBDocument | None:
    """Take the oldest new version waiting to be compared and compare it."""
    with transaction.atomic():
        doc = (
            KBDocument.objects.select_for_update(skip_locked=True)
            .filter(state=KBDocument.State.AWAITING_AUDIT)
            .order_by("id")
            .first()
        )
        if doc is None:
            return None
        save_section_changes(doc, get_llm)
    return doc
