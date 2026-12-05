"""Domain models for documents, pages, chunks and ingestion jobs.

Ported from agensus `core/models/document`, `core/models/job` and the
`ingestion_status` table, reshaped for pgvector: chunks and their vectors live
in Postgres next to the document (agensus kept them in Qdrant and page/summary
text in blobs), so a document and everything derived from it is written and
deleted in one transaction.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Any, Optional

from pydantic import BaseModel


class ScopeType(StrEnum):
    PERSONAL = "PERSONAL"
    PROJECT = "PROJECT"
    CONVERSATION = "CONVERSATION"
    GROUP = "GROUP"
    ORG = "ORG"


class JobStatus(StrEnum):
    PENDING = "PENDING"  # upload URL issued, bytes not confirmed
    QUEUED = "QUEUED"  # confirmed, waiting for the consumer
    EXTRACTING = "EXTRACTING"
    CHUNKING = "CHUNKING"
    EMBEDDING = "EMBEDDING"
    SUMMARIZING = "SUMMARIZING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"

    @property
    def is_terminal(self) -> bool:
        return self in (JobStatus.COMPLETED, JobStatus.FAILED)


class Document(BaseModel):
    id: str
    title: str
    owner_user_id: str
    scope_type: ScopeType
    scope_id: Optional[str] = None
    blob_key: str
    original_filename: str
    content_type: Optional[str] = None
    size_bytes: int = 0
    document_type: Optional[str] = None
    total_pages: Optional[int] = None
    summary: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class DocumentPage(BaseModel):
    page_number: int
    content: str


class Chunk(BaseModel):
    id: str
    document_id: str
    chunk_index: int
    text: str
    metadata: Optional[dict[str, Any]] = None


class ScoredChunk(Chunk):
    document_title: str
    score: float


class IngestionJob(BaseModel):
    id: str
    owner_user_id: str
    document_id: Optional[str] = None
    blob_key: str
    original_filename: str
    content_type: Optional[str] = None
    size_bytes: int = 0
    scope_type: ScopeType
    scope_id: Optional[str] = None
    status: JobStatus
    error: Optional[str] = None
    chunk_count: Optional[int] = None
    vector_count: Optional[int] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    completed_at: Optional[str] = None


class ExtractedDocument(BaseModel):
    """What an extractor returns: one markdown string per page."""

    pages: list[str]
    document_type: Optional[str] = None

    @property
    def text(self) -> str:
        return "\n\n".join(self.pages)
