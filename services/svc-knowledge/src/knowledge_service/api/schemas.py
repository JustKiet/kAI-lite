"""Wire shapes (mirroring agensus `features/documents/schemas.py` where they overlap)."""

from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, Field

from knowledge_service.services.visibility import Viewer, can_manage
from knowledge_service.types import Chunk, Document, IngestionJob, JobStatus, ScopeType


class IngestionInfo(BaseModel):
    job_id: str
    status: JobStatus
    error: Optional[str] = None
    chunk_count: Optional[int] = None
    vector_count: Optional[int] = None
    completed_at: Optional[str] = None

    @classmethod
    def of(cls, job: Optional[IngestionJob]) -> Optional["IngestionInfo"]:
        if job is None:
            return None
        return cls(
            job_id=job.id,
            status=job.status,
            error=job.error,
            chunk_count=job.chunk_count,
            vector_count=job.vector_count,
            completed_at=job.completed_at,
        )


class DocumentItem(BaseModel):
    id: str
    title: str
    original_filename: str
    content_type: Optional[str] = None
    size_bytes: int
    document_type: Optional[str] = None
    total_pages: Optional[int] = None
    scope_type: ScopeType
    scope_id: Optional[str] = None
    owner_user_id: str
    can_manage: bool
    # The latest ingestion's status; COMPLETED means searchable and mentionable.
    status: Optional[JobStatus] = None
    ingestion: Optional[IngestionInfo] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None

    @classmethod
    def of(cls, doc: Document, job: Optional[IngestionJob], viewer: Viewer) -> "DocumentItem":
        return cls(
            **doc.model_dump(exclude={"summary", "blob_key"}),
            can_manage=can_manage(doc, viewer),
            status=job.status if job else None,
            ingestion=IngestionInfo.of(job),
        )


class DocumentDetail(DocumentItem):
    summary: Optional[str] = None

    @classmethod
    def of(cls, doc: Document, job: Optional[IngestionJob], viewer: Viewer) -> "DocumentDetail":
        return cls(**DocumentItem.of(doc, job, viewer).model_dump(), summary=doc.summary)


class DocumentList(BaseModel):
    documents: list[DocumentItem]


class ChunkOut(BaseModel):
    id: str
    chunk_index: int
    text: str
    metadata: Optional[dict[str, Any]] = None

    @classmethod
    def of(cls, chunk: Chunk) -> "ChunkOut":
        return cls(id=chunk.id, chunk_index=chunk.chunk_index, text=chunk.text, metadata=chunk.metadata)


class ChunkList(BaseModel):
    document_id: str
    chunks: list[ChunkOut]
    total: int


class UpdateChunkRequest(BaseModel):
    text: str = Field(min_length=1, max_length=50_000)


class PageOut(BaseModel):
    page_number: int
    content: str


class PageList(BaseModel):
    document_id: str
    pages: list[PageOut]
    total: int


class SummaryOut(BaseModel):
    document_id: str
    summary: Optional[str] = None


class DownloadOut(BaseModel):
    url: str
    filename: str


class UploadRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    content_type: Optional[str] = Field(default=None, max_length=255)
    size_bytes: int = Field(ge=0)
    scope_type: ScopeType = ScopeType.PERSONAL
    scope_id: Optional[str] = Field(default=None, max_length=36)


class UploadResponse(BaseModel):
    job_id: str
    upload_url: str
    # The PUT must send exactly this Content-Type, or the signature fails.
    content_type: Optional[str] = None


class JobOut(BaseModel):
    job_id: str
    document_id: Optional[str] = None
    filename: str
    status: JobStatus
    error: Optional[str] = None
    scope_type: ScopeType
    scope_id: Optional[str] = None
    chunk_count: Optional[int] = None
    completed_at: Optional[str] = None

    @classmethod
    def of(cls, job: IngestionJob) -> "JobOut":
        return cls(
            job_id=job.id,
            document_id=job.document_id,
            filename=job.original_filename,
            status=job.status,
            error=job.error,
            scope_type=job.scope_type,
            scope_id=job.scope_id,
            chunk_count=job.chunk_count,
            completed_at=job.completed_at,
        )


class JobList(BaseModel):
    jobs: list[JobOut]
