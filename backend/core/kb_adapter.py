"""Adapter: the only place that knows HOW the company's knowledge base is stored.

The auditor asks simple questions ("give me all chunks", "find similar chunks", ...).
To support another vector store (OpenSearch, Pinecone, a Bedrock Knowledge Base),
write another class with the same methods. The rest of the auditor does not change.

The Postgres adapter opens the connection in read-only mode: the auditor never writes
to the company's knowledge base.
"""
from __future__ import annotations

from abc import ABC, abstractmethod

import psycopg
from psycopg.rows import dict_row

from .records import KBChunkRecord, KBDocRecord



_CHUNK_COLUMNS = "id, document_id, position, heading_path, text, content_hash"
_DOC_COLUMNS = (
    # "d.effective_date, "
    "d.id, d.path, d.title,  d.version, d.status, d.owner, d.departments, "
    "d.source, d.state, d.doc_id, d.audience"
)

# Documents the audit checks: everything that has chunks and is not rejected.
# (processing / failed documents have no chunks yet; rejected ones must not be compared any more)
AUDITED_STATES = ["live", "awaiting_audit", "awaiting_approval"]


def _chunk(row: dict) -> KBChunkRecord:
    return KBChunkRecord(
        id=row["id"],
        doc_id=row["document_id"],
        position=row["position"],
        heading_path=row["heading_path"],
        text=row["text"],
        content_hash=row["content_hash"],
    )


def _doc(row: dict) -> KBDocRecord:
    return KBDocRecord(
        id=row["id"],
        path=row["path"],
        title=row["title"],
        version=row["version"],
        # effective_date=row["effective_date"],
        status=row["status"],
        owner=row["owner"],
        chunk_count=row.get("chunk_count", 0) or 0,
        departments=list(row.get("departments") or []),
        source=row.get("source") or "folder",
        state=row.get("state") or "live",
        doc_id=row.get("doc_id") or "",
        audience=row.get("audience") or "",
    )


def _vector_literal(vector: list[float]) -> str:
    return "[" + ",".join(f"{x:.7f}" for x in vector) + "]"



class KBAdapter(ABC):
    """Contract for any storage that holds the company's knowledge base.

    The chat and the auditor depend only on this interface, never on a
    specific database. To support another store (OpenSearch, Pinecone, a
    Bedrock Knowledge Base), write a new class that implements every
    abstract method below. The rest of the code does not change.

    A subclass that misses an abstract method cannot be created: Python
    raises a TypeError as soon as you try to instantiate it.

    Methods:
        list_documents, get_document, get_documents: read document details.
        list_chunks, get_chunk: read chunks (pieces of documents).
        find_similar: chunks most similar to a given stored chunk
            (used by the auditor to find candidate pairs).
        search_by_vector: chunks most similar to a question vector, limited
            to documents the user may see (used by the chat).
        get_neighbors: chunks just before and after a given chunk in the
            same document (used by the investigator agent).
        close: release resources such as database connections. Optional;
            the default does nothing.

    Implementations: PgvectorKBAdapter (Postgres + pgvector, read-only).
    """


    @abstractmethod
    def list_documents(self) -> list[KBDocRecord]: ...

    @abstractmethod
    def get_document(self, doc_id: int) -> KBDocRecord | None: ...

    @abstractmethod
    def get_documents(self, doc_ids) -> list[KBDocRecord]:
        """Only the listed documents (the chat needs the details of the few documents its search found)."""

    @abstractmethod
    def list_chunks(self) -> list[KBChunkRecord]: ...

    @abstractmethod
    def get_chunk(self, chunk_id: int) -> KBChunkRecord | None: ...

    @abstractmethod
    def find_similar(self, chunk_id: int, k: int) -> list[tuple[int, float]]:
        """Return up to k (chunk_id, cosine_similarity) pairs, most similar first, excluding the chunk itself."""

    @abstractmethod
    def search_by_vector(
        self, vector: list[float], k: int, departments: list[str] | None = None
    ) -> list[tuple[KBChunkRecord, float]]:
        """Most similar chunks. departments=None -> all documents; otherwise only documents
        open to everyone or to one of the given departments."""

    @abstractmethod
    def get_neighbors(self, chunk_id: int, window: int = 1) -> list[KBChunkRecord]:
        """Chunks just before/after this one in the same document."""

    def close(self) -> None:
        pass




class PgvectorKBAdapter(KBAdapter):

    """Postgres + pgvector implementation of KBAdapter (read-only).

    Reads the simulated QuickBite KB tables (kb_documents, kb_chunks) in Postgres + pgvector.

        Reads the simulated QuickBite knowledge base from two tables:
            kb_documents: one row per document (title, version, status, state,
                departments, ...).
            kb_chunks: one row per piece of a document (text, position, and the
                `embedding` vector used for similarity search).

        Similarity search uses pgvector's cosine distance operator (<=>), with
        similarity = 1 - distance, so higher means more similar.

        Access rules (search_by_vector):
            - Only active final documents are searched (source 'consolidated').
            Uploaded versions and previous finals are never used.
            - A document is visible if it has no departments (open to everyone),
            or shares a department with the user, or if departments=None
            (no restriction). The filter runs in SQL, so restricted text never
            leaves the database.

        The connection is opened in read-only mode: this class never writes to
        the knowledge base. Create one instance per use and call close() when
        done. A connection is not shared between threads.

        Args:
            dsn: Postgres connection string (cfg.kb_database_url).

        Methods:
            list_documents, get_document, get_documents: document details.
            list_chunks, get_chunk, get_neighbors: chunk text and context.
            find_similar: nearest chunks to a stored chunk (auditor).
            search_by_vector: nearest chunks to a question vector (chat).
            close: close the database connection.
        """

    def __init__(self, dsn: str):
        self.conn = psycopg.connect(dsn, autocommit=True, row_factory=dict_row) #row_factory=dict_row returns each row as a dictionary (row["title"]) instead of a tuple.
        self.conn.execute("SET default_transaction_read_only = on")  #read_only = on means this connection can never change data.
        # Old versions have nearly the same vectors as the final document. Without this, the vector index could
        # return only those, and the filter in search_by_vector would then leave too few results.
        self.conn.execute("SET hnsw.iterative_scan = strict_order")

    def close(self) -> None:
        self.conn.close()

    def list_documents(self) -> list[KBDocRecord]:
        """Return every document in the knowledge base, with its chunk count.

            Includes documents in all states (live, processing, awaiting audit,
            rejected, ...), including ones that have no chunks yet (chunk_count is 0).
            No department filtering is applied, so this is for the auditor and the
            Documents page, not for chat.

            Returns:
                A list of KBDocRecord, sorted by file path.
        """
        rows = self.conn.execute(
            f"""
            SELECT {_DOC_COLUMNS}, COUNT(c.id) AS chunk_count
            FROM kb_documents d
            LEFT JOIN kb_chunks c ON c.document_id = d.id
            GROUP BY d.id
            ORDER BY d.path
            """
        ).fetchall()

        return [_doc(r) for r in rows]


    def get_document(self, doc_id: int) -> KBDocRecord | None:
        row = self.conn.execute(f"SELECT {_DOC_COLUMNS} FROM kb_documents d WHERE d.id = %s", (doc_id,)).fetchone()
       
        return _doc(row) if row else None


    def get_documents(self, doc_ids) -> list[KBDocRecord]:
        ids = sorted({int(i) for i in doc_ids})

        if not ids:
            return []
        
        rows = self.conn.execute(
            f"SELECT {_DOC_COLUMNS} FROM kb_documents d WHERE d.id = ANY(%(ids)s)", {"ids": ids}
        ).fetchall()

        return [_doc(r) for r in rows]



    def list_chunks(self) -> list[KBChunkRecord]:
        """Return every chunk the audit should check.

            Includes chunks of documents whose state is in AUDITED_STATES (live,
            awaiting_audit, awaiting_approval). Rejected documents are excluded.
            No department filtering is applied, because the auditor must see all
            documents. The embedding vectors are not loaded.

            Returns:
                A list of KBChunkRecord, ordered by document and then by position
                within the document.
        """

        rows = self.conn.execute(
            """
            SELECT c.id, c.document_id, c.position, c.heading_path, c.text, c.content_hash
            FROM kb_chunks c
            JOIN kb_documents d ON d.id = c.document_id
            WHERE d.state = ANY(%(states)s)
            ORDER BY c.document_id, c.position
            """,
            {"states": AUDITED_STATES},
        ).fetchall()

        return [_chunk(r) for r in rows]

    

    def get_chunk(self, chunk_id: int) -> KBChunkRecord | None:
        row = self.conn.execute(f"SELECT {_CHUNK_COLUMNS} FROM kb_chunks WHERE id = %s", (chunk_id,)).fetchone()
        return _chunk(row) if row else None


    def find_similar(self, chunk_id: int, k: int) -> list[tuple[int, float]]:
        # <=> is pgvector's cosine distance; similarity = 1 - distance.
        """Return the k chunks most similar to a stored chunk.

            Uses the stored embedding of the given chunk and pgvector's cosine
            distance (<=>); similarity = 1 - distance, so higher means more similar.
            Only chunks of documents in AUDITED_STATES are considered, and the chunk
            itself is excluded. No department filtering is applied (the auditor must
            see all documents).

            Args:
                chunk_id: ID of the chunk to compare against.
                k: Maximum number of results.

            Returns:
                A list of (chunk_id, cosine_similarity) pairs, most similar first.
                Empty if the chunk has no embedding or does not exist.
            """
        rows = self.conn.execute(
            """
            SELECT c.id, 1 - (c.embedding <=> src.embedding) AS similarity
            FROM kb_chunks c
            JOIN kb_documents d ON d.id = c.document_id,
                 (SELECT embedding FROM kb_chunks WHERE id = %(id)s) AS src
            WHERE c.id <> %(id)s
              AND d.state = ANY(%(states)s)
            ORDER BY c.embedding <=> src.embedding
            LIMIT %(k)s
            """,
            {"id": chunk_id, "k": k, "states": AUDITED_STATES},
        ).fetchall()

        return [(r["id"], float(r["similarity"])) for r in rows]

    

    def search_by_vector(
        self, vector: list[float], k: int, departments: list[str] | None = None
    ) -> list[tuple[KBChunkRecord, float]]:
        # Only active final documents (uploaded versions and previous finals are never used).
        # Access filter: documents with an empty departments list are open to everyone;
        # `?|` is true if the JSON array contains any of the given department names.

        """Return the k chunks most similar to a query vector, respecting access.

            Uses pgvector's cosine distance (<=>); similarity = 1 - distance, so
            higher means more similar.

            Only chunks of active final documents are searched. A document
            is visible if it has no departments (open to everyone), shares a
            department with the given list, or if departments is None (no
            restriction). The filter runs in SQL, so restricted text never leaves
            the database.

            Args:
                vector: Embedding of the user's question (length EMBED_DIM).
                k: Maximum number of chunks to return.
                departments: The user's allowed departments. None means all
                    documents; an empty list means only documents open to everyone.

            Returns:
                A list of (KBChunkRecord, cosine_similarity) pairs, most similar
                first. These are raw search hits: audit rules (lost contradictions,
                held passages) are applied later by the caller.
            """

        print("############ departments ", departments)
        
        rows = self.conn.execute(
            """
            SELECT c.id, c.document_id, c.position, c.heading_path, c.text, c.content_hash,
                   1 - (c.embedding <=> %(v)s::vector) AS similarity
            FROM kb_chunks c
            JOIN kb_documents d ON d.id = c.document_id
            WHERE d.state = 'live'
              AND d.source = 'consolidated'
              AND d.is_active
              AND (%(see_all)s
                   OR jsonb_array_length(d.departments) = 0
                   OR d.departments ?| %(depts)s::text[])
            ORDER BY c.embedding <=> %(v)s::vector
            LIMIT %(k)s
            """,
            {
                "v": _vector_literal(vector),
                "k": k,
                "see_all": departments is None,
                "depts": list(departments or []) or [""],
            },
        ).fetchall()

        return [(_chunk(r), float(r["similarity"])) for r in rows]

    

    def get_neighbors(self, chunk_id: int, window: int = 1) -> list[KBChunkRecord]:
        """Return the chunks just before and after a chunk in the same document.

            Gives the investigator agent surrounding context for a passage. The chunk
            itself is not included. No document state or department filtering is
            applied. Embeddings are not loaded.

            Args:
                chunk_id: ID of the chunk to look around.
                window: How many positions to include on each side
                    (1 means the previous and next chunk).

            Returns:
                A list of KBChunkRecord in reading order (by position). Fewer than
                2 * window at the start or end of a document, and empty if the
                document has only this chunk or the chunk does not exist.
        """
        
        rows = self.conn.execute(
            """
            SELECT n.id, n.document_id, n.position, n.heading_path, n.text, n.content_hash
            FROM kb_chunks n
            JOIN kb_chunks c ON n.document_id = c.document_id
            WHERE c.id = %(id)s
              AND n.id <> c.id
              AND n.position BETWEEN c.position - %(w)s AND c.position + %(w)s
            ORDER BY n.position
            """,
            {"id": chunk_id, "w": window},
        ).fetchall()

        return [_chunk(r) for r in rows]
