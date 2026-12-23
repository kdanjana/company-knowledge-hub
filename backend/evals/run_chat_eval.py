"""Chat evaluation, step 1: does retrieval find the right passages?

Two commands:

  python -m evals.run_chat_eval --check-only
      Checks the QUESTION FILE against the chunks. Every must_find phrase has to exist inside a
      single chunk. If it does not, the question is broken (or the chunker cut the sentence in half).
      No search and no AWS call is involved.

  python -m evals.run_chat_eval --k 4
      Runs every question through a retriever and reports the hit rate.

A "retriever" is any function:  retriever(question, k) -> list of Retrieved, best first.
Right now the only retriever here is a keyword search (BM25), used as a BASELINE.
Later we add one that uses Titan embeddings + pgvector, and compare it with this baseline.
"""
from __future__ import annotations

import argparse
import math
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import yaml

# Make `core` importable wherever the script is started from (backend/ is one folder up from evals/).
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.chunking import Chunk, chunk_markdown, parse_document  # noqa: E402

HERE = Path(__file__).resolve().parent  # backend/evals
DATA_DIR = HERE.parents[1] / "data"  # <project>/data : every input .md file lives somewhere under here
QUESTIONS_DIR = DATA_DIR / "chat_eval"  # <project>/data/chat_eval : the question file lives here
CATEGORIES = ["direct", "paraphrase", "multi_chunk", "tricky", "not_found"]


# ---------- data ----------


@dataclass
class DocChunk(Chunk):
    """A chunk plus the file it came from. The chat searches ALL documents, so we must know which one."""

    doc: str = ""


@dataclass
class Retrieved:
    doc: str
    position: int
    heading_path: str
    text: str
    score: float


Retriever = Callable[[str, int], list[Retrieved]]


def norm(text: str) -> str:
    """Lowercase and collapse all whitespace, so line breaks and double spaces do not matter."""
    return " ".join(text.lower().split())


def load_questions(path: Path) -> list[dict]:
    return yaml.safe_load(path.read_text(encoding="utf-8"))["questions"]


def build_chunks(docs_dir: Path) -> list[DocChunk]:
    """Chunk every .md file in docs_dir, exactly like the real ingestion will."""
    chunks: list[DocChunk] = []
    for path in sorted(docs_dir.rglob("*.md")):
        meta, body = parse_document(path.read_text(encoding="utf-8"))
        title = str(meta.get("title") or path.stem)
        for c in chunk_markdown(body, default_title=title):
            chunks.append(DocChunk(position=c.position, heading_path=c.heading_path, text=c.text, doc=path.name))
    return chunks


# ---------- baseline retriever: BM25 keyword search ----------

STOPWORDS = set(
    "a an and are as at be but by can do does for from get have how i if in is it me my of on or so that the "
    "their there this to was what when which who will with you your we our".split()
)


def tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+", text.lower()) if t not in STOPWORDS]


class Bm25Retriever:
    """Classic keyword ranking. Matches WORDS, not meaning. A fair baseline to beat with embeddings."""

    def __init__(self, chunks, k1: float = 1.5, b: float = 0.75):
        self.chunks, self.k1, self.b = chunks, k1, b
        self.docs = [tokens(c.embed_text()) for c in chunks]  # heading path + text, like we embed
        self.avg_len = sum(len(d) for d in self.docs) / len(self.docs)
        doc_freq = Counter()
        for d in self.docs:
            doc_freq.update(set(d))
        n = len(self.docs)
        self.idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in doc_freq.items()}

    def __call__(self, question: str, k: int) -> list[Retrieved]:
        query = set(tokens(question))
        scored = []
        for chunk, doc in zip(self.chunks, self.docs):
            counts = Counter(doc)
            score = 0.0
            for term in query & counts.keys():
                tf = counts[term]
                score += self.idf[term] * tf * (self.k1 + 1) / (tf + self.k1 * (1 - self.b + self.b * len(doc) / self.avg_len))
            scored.append(Retrieved(chunk.doc, chunk.position, chunk.heading_path, chunk.text, score))
        scored.sort(key=lambda r: r.score, reverse=True)
        return scored[:k]


# ---------- step A: is the question file itself correct? ----------


def check_dataset(questions: list[dict], chunks) -> list[str]:
    problems = []
    for q in questions:
        phrases = q.get("must_find", [])
        if q["should_answer"] and not phrases:
            problems.append(f"{q['id']}: should_answer is true but must_find is empty")
        if not q["should_answer"] and phrases:
            problems.append(f"{q['id']}: should_answer is false but must_find is not empty")
        for phrase in phrases:
            if not any(norm(phrase) in norm(c.text) for c in chunks):
                problems.append(f"{q['id']}: phrase is not inside any single chunk: {phrase!r}")
    return problems


def print_gold_chunks(questions: list[dict], chunks) -> None:
    print("\nWhich chunk holds each phrase (the 'gold' chunks):")
    for q in questions:
        if not q["should_answer"]:
            continue
        where = [[f"{c.doc}#{c.position}" for c in chunks if norm(p) in norm(c.text)] for p in q["must_find"]]
        print(f"  {q['id']} [{q['category']:<11}] chunks {where}")


# ---------- step B: how good is retrieval? ----------


def evaluate(questions: list[dict], retriever: Retriever, k: int) -> list[dict]:
    rows = []
    for q in questions:
        results = retriever(q["question"], k)
        row = {"id": q["id"], "category": q["category"], "question": q["question"],
               "answerable": q["should_answer"], "top_score": results[0].score if results else 0.0}
        if q["should_answer"]:
            texts = [norm(r.text) for r in results]
            missing = [p for p in q["must_find"] if not any(norm(p) in t for t in texts)]
            row["hit"] = not missing
            row["missing"] = missing
            row["rank"] = next((i + 1 for i, t in enumerate(texts) if any(norm(p) in t for p in q["must_find"])), None)
        rows.append(row)
    return rows


def report(rows: list[dict], k: int) -> None:
    answerable = [r for r in rows if r["answerable"]]
    print(f"\nRETRIEVAL RESULTS  (k = {k}, {len(answerable)} answerable questions)\n")
    print(f"  {'category':<13}{'hit@'+str(k):>8}   questions")
    for cat in CATEGORIES:
        rs = [r for r in answerable if r["category"] == cat]
        if rs:
            hits = sum(r["hit"] for r in rs)
            print(f"  {cat:<13}{hits:>3}/{len(rs):<4}{hits / len(rs):>7.0%}")
    hits = sum(r["hit"] for r in answerable)
    mrr = sum(1 / r["rank"] for r in answerable if r["rank"]) / len(answerable)
    print(f"  {'OVERALL':<13}{hits:>3}/{len(answerable):<4}{hits / len(answerable):>7.0%}    MRR = {mrr:.2f}")
    print("  (MRR: 1.00 means the right chunk was always ranked first; 0.50 means about second.)")

    misses = [r for r in answerable if not r["hit"]]
    if misses:
        print("\nMISSES")
        for r in misses:
            print(f"  {r['id']} [{r['category']}] {r['question']}")
            for p in r["missing"]:
                print(f"      not retrieved: {p[:80]!r}")

    unanswerable = [r for r in rows if not r["answerable"]]
    if unanswerable:
        print("\nTOP SCORE: answerable vs not-found questions (to choose a 'not found' threshold later)")
        a = [r["top_score"] for r in answerable]
        u = [r["top_score"] for r in unanswerable]
        print(f"  answerable : lowest {min(a):.2f}, average {sum(a) / len(a):.2f}")
        print(f"  not found  : highest {max(u):.2f}, average {sum(u) / len(u):.2f}")
        if max(u) < min(a):
            print("  -> a threshold between these two numbers separates them perfectly.")
        else:
            print("  -> the two groups overlap, so no single threshold separates them cleanly.")


# ---------- main ----------


def default_questions_file() -> Path:
    """data/chat_eval/eval_questions.yml (a .yaml extension also works)."""
    for name in ("eval_questions.yml", "eval_questions.yaml"):
        if (QUESTIONS_DIR / name).exists():
            return QUESTIONS_DIR / name
    return QUESTIONS_DIR / "eval_questions.yml"



def main() -> int:
    parser = argparse.ArgumentParser(description="Chat evaluation: retrieval step.")
    parser.add_argument("--docs-dir", type=Path, default=DATA_DIR, help="folder searched (including sub-folders) for .md files")
    parser.add_argument("--questions", type=Path, default=default_questions_file(), help="the question file")
    parser.add_argument("--k", type=int, default=4, help="how many chunks the retriever returns")
    parser.add_argument("--check-only", action="store_true", help="only validate the question file")
    args = parser.parse_args()

    if not args.questions.exists():
        print(f"Question file not found: {args.questions}")
        return 1
    questions = load_questions(args.questions)
    chunks = build_chunks(args.docs_dir)
    if not chunks:
        print(f"No .md files found in {args.docs_dir}")
        return 1
    documents = sorted({c.doc for c in chunks})
    print(f"{len(documents)} document(s) {documents} -> {len(chunks)} chunks | {len(questions)} questions")

    problems = check_dataset(questions, chunks)
    if problems:
        print("\nPROBLEMS IN THE QUESTION FILE:")
        for p in problems:
            print("  -", p)
        return 1
    print("Question file check: OK (every must_find phrase is inside a single chunk)")

    if args.check_only:
        print_gold_chunks(questions, chunks)
        return 0

    report(evaluate(questions, Bm25Retriever(chunks), args.k), args.k)
    return 0


if __name__ == "__main__":
    sys.exit(main())