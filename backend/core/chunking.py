"""Reading Markdown documents and splitting them into chunks.

How a file becomes chunks (two passes, then the text we embed):

    1. parse_document   front matter (metadata) + body
    2. chunk_markdown   pass 1: split by headings   (LangChain MarkdownHeaderTextSplitter)
                        pass 2: split LONG sections  (LangChain RecursiveCharacterTextSplitter)
    3. Chunk.embed_text heading path + text, which is what the embedding model receives

Each chunk keeps its heading path (e.g. "Refund Policy > India > Refund window"), so a
condition written in a heading (like a region) stays attached to the text.

Design rules (see the author guidelines):
- Heading splitting does most of the work. Short sections stay whole.
- Size splitting is only a safety net for sections that are too long.
- Overlap only ever happens INSIDE one section; it never crosses a heading.
- Cuts happen at sentence ends, and the full stop stays with its own sentence.
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import date

import yaml
from langchain_text_splitters import MarkdownHeaderTextSplitter, RecursiveCharacterTextSplitter

# ---------- settings ----------

DEFAULT_MAX_CHARS = 1000  # about 150-250 words: big enough for a rule + its conditions, small enough to stay on one topic
DEFAULT_OVERLAP_CHARS = 100  # about one sentence. Overlap only repeats WHOLE pieces, so it must be at least one sentence long

# Boundaries the size splitter tries, biggest first: blank line, line break, sentence end, space, anywhere.
SEPARATORS = ["\n\n", "\n", ". ", " ", ""]

# Split on every heading level (# to ######). The splitter returns each heading in metadata under h1..h6.
HEADING_KEYS = [f"h{level}" for level in range(1, 7)]
HEADERS_TO_SPLIT_ON = [("#" * level, f"h{level}") for level in range(1, 7)]

# Optional YAML block between two '---' lines at the very start of the file.
FRONT_MATTER_RE = re.compile(r"^---[ \t]*\n(.*?)\n---[ \t]*(?:\n|$)", re.DOTALL)


# ---------- small helpers ----------


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _normalize(raw: str) -> str:
    """Make the text the same on every system.

    Files saved on Windows can start with a BOM (an invisible character) and use CRLF line endings.
    Both would break the front-matter pattern and change the chunk text (and so its hash).
    """
    return raw.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")


def parse_document(raw: str) -> tuple[dict, str]:
    """Split a Markdown file into its front-matter metadata and its body.

    The front matter is an optional YAML block at the very start of the file,
    between two '---' lines (for example title, version, effective_date,
    status). The body is everything after it and is what gets chunked.

    Args:
        raw: The full text of the Markdown file.

    Returns:
        A tuple (meta, body):
            meta: The front matter as a dict. Empty ({}) if the file has no
                front matter, if the block is empty, or if it is not a
                key: value mapping.
            body: The text after the front matter. If there is no front
                matter, the whole text.

    Raises:
        yaml.YAMLError: If the front matter block is not valid YAML.

    Notes:
        Uses yaml.safe_load, so the file cannot run code while being parsed.
        A leading BOM and Windows (CRLF) line endings are handled.
    """
    raw = _normalize(raw)

    match = FRONT_MATTER_RE.match(raw)
    if not match:
        return {}, raw

    meta = yaml.safe_load(match.group(1)) or {}
    if not isinstance(meta, dict):
        meta = {}

    return meta, raw[match.end():]


def parse_date(value: object) -> date | None:
    if isinstance(value, date):
        return value
    if isinstance(value, str) and value.strip():
        try:
            return date.fromisoformat(value.strip())
        except ValueError:
            return None
    return None


# ---------- the chunk ----------


@dataclass
class Chunk:
    position: int
    heading_path: str
    text: str

    @property
    def content_hash(self) -> str:
        return sha256(f"{self.heading_path}\n{self.text}")

    def embed_text(self) -> str:
        """Text sent to the embedding model: headings + body, so context is part of the meaning."""
        return f"{self.heading_path}\n{self.text}" if self.heading_path else self.text


def _heading_path(metadata: dict) -> str:
    """Build 'Refund Policy > India > Refund window' from the h1..h6 values the splitter found."""
    return " > ".join(metadata[key] for key in HEADING_KEYS if metadata.get(key))


# ---------- chunking ----------


def chunk_markdown(
    body: str,
    default_title: str = "",
    max_chars: int = DEFAULT_MAX_CHARS,
    overlap_chars: int = DEFAULT_OVERLAP_CHARS,
) -> list[Chunk]:
    """Split a Markdown body into chunks: by heading first, then by size only where a section is too long.

    Pass 1 (headings): MarkdownHeaderTextSplitter cuts the body at every heading (# to ######).
    Each section carries its headings as metadata, which we join into the heading path.
    A heading that only contains sub-headings has no text of its own and produces no chunk.

    Pass 2 (size): RecursiveCharacterTextSplitter cuts any section longer than max_chars. It tries a
    blank line first, then a line break, then a sentence end, then a space, and only cuts inside a
    word as a last resort. Sections that already fit are returned unchanged.

    Args:
        body: The document text without front matter (see parse_document).
        default_title: Heading path used for text that appears before the first heading.
            Empty by default (those chunks then have an empty heading path).
        max_chars: Maximum length of a chunk in characters.
        overlap_chars: When a long section is split, neighbouring chunks may share up to this many
            characters. Only WHOLE sentences are repeated, so a value smaller than one sentence
            means no overlap at all. 0 turns overlap off. Overlap never crosses a heading boundary.

    Returns:
        A list of Chunk objects in reading order, numbered from 0 by position.

    Raises:
        ValueError: If max_chars is not positive, or overlap_chars is negative or not smaller
            than max_chars.

    Notes:
        The heading line itself is not part of the chunk text, only of its heading_path.
        Chunks of one long section share the same heading path.
        Changing the settings or the splitting rules changes chunk text, and so content_hash:
        cached verdicts no longer match and the chunks must be embedded again.
    """
    if max_chars <= 0:
        raise ValueError("max_chars must be greater than 0.")
    if not 0 <= overlap_chars < max_chars:
        raise ValueError("overlap_chars must be 0 or more, and smaller than max_chars.")

    header_splitter = MarkdownHeaderTextSplitter(headers_to_split_on=HEADERS_TO_SPLIT_ON, strip_headers=True)
    size_splitter = RecursiveCharacterTextSplitter(
        chunk_size=max_chars,
        chunk_overlap=overlap_chars,
        separators=SEPARATORS,
        keep_separator="end",  # the full stop stays at the end of its sentence, not at the start of the next chunk
    )

    sections = header_splitter.split_text(_normalize(body))
    # split_documents (not split_text): overlap stays inside each section and the heading metadata is kept.
    pieces = size_splitter.split_documents(sections)

    chunks: list[Chunk] = []
    for piece in pieces:
        text = piece.page_content.strip()
        if not text:
            continue
        heading_path = _heading_path(piece.metadata) or default_title
        chunks.append(Chunk(position=len(chunks), heading_path=heading_path, text=text))
    return chunks


def normalize_heading(heading: str) -> str:
    """'8. IT Support' and '9. IT Support' are the same section."""
    heading = re.sub(r"^\d+(\.\d+)*\.?\s*", "", heading.strip().lower())
    return " ".join(heading.split())


SECTION_HEADING_RE = re.compile(r"^(#{1,2})\s+(.+?)\s*#*\s*$")
TITLE_KEY = "#title"
INTRO_KEY = "#intro"


def extract_markdown_sections(body: str) -> list[dict]:
    """Cut a Markdown body into its sections: every '#' or '##' heading with everything below it
    ('###' and deeper headings stay inside their section).

    Each section: {"key", "heading", "level", "content"}. The key is what two versions are matched by:
    the heading without its number, TITLE_KEY for the document title (the only '#' heading, so a changed
    title is still the same section), or INTRO_KEY for text before the first heading (level 0).
    Lines that start with '#' inside a ``` code block are not headings."""
    sections: list[dict] = []
    current: dict | None = None
    in_code = False

    for line in _normalize(body).splitlines():
        stripped = line.strip()
        if stripped.startswith(("```", "~~~")):
            in_code = not in_code
        match = None if in_code else SECTION_HEADING_RE.match(stripped)
        if match:
            heading = match.group(2).strip()
            current = {"key": normalize_heading(heading), "heading": heading, "level": len(match.group(1)), "lines": []}
            sections.append(current)
            continue
        if current is None:
            current = {"key": INTRO_KEY, "heading": "Introduction", "level": 0, "lines": []}
            sections.append(current)
        current["lines"].append(line)

    titles = [s for s in sections if s["level"] == 1]
    if len(titles) == 1:
        titles[0]["key"] = TITLE_KEY
    for section in sections:
        section["content"] = "\n".join(section.pop("lines")).strip()
    return [s for s in sections if s["content"] or s["level"] == 1]


def duplicate_sections(sections: list[dict]) -> list[str]:
    """Headings used more than once in one document (numbers ignored). Such sections cannot be matched."""
    seen: set[str] = set()
    repeated = []
    for section in sections:
        if section["key"] in seen:
            repeated.append(section["heading"])
        seen.add(section["key"])
    return repeated


def compare_sections(old_sections: list[dict], new_sections: list[dict]) -> list[dict]:
    """Compare the sections of the final document (old) with those of a new version, matched by key.

    change_type:
        unchanged: in both, same text.
        modified:  in both, different text.
        added:     only in the new version.
        missing:   only in the old document (listed last)."""
    old_by_key = {s["key"]: s for s in old_sections}
    new_keys = {s["key"] for s in new_sections}

    results = []
    for new in new_sections:
        old = old_by_key.get(new["key"])
        if old is None:
            change_type = "added"
        elif old["content"] == new["content"]:
            change_type = "unchanged"
        else:
            change_type = "modified"
        results.append({
            "key": new["key"],
            "heading": new["heading"],
            "level": new["level"],
            "change_type": change_type,
            "old_content": old["content"] if old else None,
            "new_content": new["content"],
        })
    for old in old_sections:
        if old["key"] not in new_keys:
            results.append({
                "key": old["key"],
                "heading": old["heading"],
                "level": old["level"],
                "change_type": "missing",
                "old_content": old["content"],
                "new_content": None,
            })
    return results


def build_consolidated_document(changes: list[dict]) -> str:
    """Build the final Markdown text from the saved section changes, in order.

    unchanged / added: the new text.   missing: the old text is kept.
    modified: the text the auditor picked ("old" or "new").
    """
    sections = []
    for change in changes:
        if change["change_type"] == "modified":
            if change["choice"] not in ("old", "new"):
                raise ValueError(f"No choice was made for section: {change['heading']}")
            text = change[f"{change['choice']}_text"]
        elif change["change_type"] == "missing":
            text = change["old_text"]
        else:
            text = change["new_text"]

        heading = f"{'#' * change['level']} {change['heading']}\n\n" if change["level"] else ""
        sections.append((heading + text).strip())
    return "\n\n".join(sections) + "\n"
