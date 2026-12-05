"""Postgres + pgvector repositories."""

from __future__ import annotations

import datetime
import uuid
from collections.abc import Sequence
from typing import Optional

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_service.config import settings as st
from knowledge_service.db.models import DocumentChunkDB, DocumentDB, DocumentPageDB, IngestionJobDB
from knowledge_service.ports.repositories import DocumentRepositoryPort, IngestionJobRepositoryPort
from knowledge_service.services.visibility import Viewer, visibility_predicate
from knowledge_service.types import (
    Chunk,
    Document,
    DocumentPage,
    IngestionJob,
    JobStatus,
    ScopeType,
    ScoredChunk,
)


def _iso(value: datetime.datetime | None) -> str | None:
    return value.isoformat() if value else None


def _document(row: DocumentDB) -> Document:
    return Document(
        id=row.id,
        title=row.title,
        owner_user_id=row.owner_user_id,
        scope_type=ScopeType(row.scope_type),
        scope_id=row.scope_id,
        blob_key=row.blob_key,
        original_filename=row.original_filename,
        content_type=row.content_type,
        size_bytes=row.size_bytes,
        document_type=row.document_type,
        total_pages=row.total_pages,
        summary=row.summary,
        created_at=_iso(row.created_at),
        updated_at=_iso(row.updated_at),
    )


def _chunk(row: DocumentChunkDB) -> Chunk:
    return Chunk(
        id=row.id, document_id=row.document_id, chunk_index=row.chunk_index, text=row.text, metadata=row.metadata_json
    )


def _job(row: IngestionJobDB) -> IngestionJob:
    return IngestionJob(
        id=row.id,
        owner_user_id=row.owner_user_id,
        document_id=row.document_id,
        blob_key=row.blob_key,
        original_filename=row.original_filename,
        content_type=row.content_type,
        size_bytes=row.size_bytes,
        scope_type=ScopeType(row.scope_type),
        scope_id=row.scope_id,
        status=JobStatus(row.status),
        error=row.error,
        chunk_count=row.chunk_count,
        vector_count=row.vector_count,
        created_at=_iso(row.created_at),
        updated_at=_iso(row.updated_at),
        completed_at=_iso(row.completed_at),
    )


def _completed_document_ids():
    """Documents whose latest ingestion completed — the only ones search sees."""
    return select(IngestionJobDB.document_id).where(IngestionJobDB.status == JobStatus.COMPLETED.value)


class SQLAlchemyDocumentRepository(DocumentRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._s = session

    async def create(self, document: Document) -> Document:
        row = DocumentDB(
            id=document.id,
            title=document.title,
            owner_user_id=document.owner_user_id,
            scope_type=document.scope_type.value,
            scope_id=document.scope_id,
            blob_key=document.blob_key,
            original_filename=document.original_filename,
            content_type=document.content_type,
            size_bytes=document.size_bytes,
            document_type=document.document_type,
        )
        self._s.add(row)
        await self._s.flush()
        return _document(row)

    async def get(self, document_id: str) -> Optional[Document]:
        row = await self._s.get(DocumentDB, document_id)
        return _document(row) if row else None

    async def get_visible(self, document_id: str, viewer: Viewer) -> Optional[Document]:
        stmt = select(DocumentDB).where(DocumentDB.id == document_id, visibility_predicate(DocumentDB, viewer))
        row = (await self._s.execute(stmt)).scalar_one_or_none()
        return _document(row) if row else None

    async def list_visible(
        self,
        viewer: Viewer,
        *,
        scope_type: Optional[ScopeType] = None,
        scope_id: Optional[str] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> list[Document]:
        if ids is not None and not ids:
            return []
        stmt = select(DocumentDB).where(visibility_predicate(DocumentDB, viewer))
        if scope_type is not None:
            stmt = stmt.where(DocumentDB.scope_type == scope_type.value)
        if scope_id is not None:
            stmt = stmt.where(DocumentDB.scope_id == scope_id)
        if ids is not None:
            stmt = stmt.where(DocumentDB.id.in_(list(ids)))
        stmt = stmt.order_by(DocumentDB.created_at.desc())
        return [_document(r) for r in (await self._s.execute(stmt)).scalars()]

    async def search_titles(self, viewer: Viewer, query: str, limit: int) -> list[Document]:
        pattern = "%" + query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = (
            select(DocumentDB)
            .where(visibility_predicate(DocumentDB, viewer), DocumentDB.title.ilike(pattern, escape="\\"))
            .order_by(DocumentDB.updated_at.desc())
            .limit(limit)
        )
        return [_document(r) for r in (await self._s.execute(stmt)).scalars()]

    async def find_by_title(self, viewer: Viewer, title: str) -> Optional[Document]:
        stmt = (
            select(DocumentDB)
            .where(visibility_predicate(DocumentDB, viewer), func.lower(DocumentDB.title) == title.lower())
            .order_by(DocumentDB.created_at.desc())
            .limit(1)
        )
        row = (await self._s.execute(stmt)).scalar_one_or_none()
        return _document(row) if row else None

    async def total_bytes(self, owner_user_id: str, scope_type: ScopeType, scope_id: str) -> int:
        stmt = select(func.coalesce(func.sum(DocumentDB.size_bytes), 0)).where(
            DocumentDB.owner_user_id == owner_user_id,
            DocumentDB.scope_type == scope_type.value,
            DocumentDB.scope_id == scope_id,
        )
        return int((await self._s.execute(stmt)).scalar_one())

    async def set_extraction(self, document_id: str, *, total_pages: int, document_type: Optional[str]) -> None:
        values: dict = {"total_pages": total_pages}
        if document_type:
            values["document_type"] = document_type
        await self._s.execute(update(DocumentDB).where(DocumentDB.id == document_id).values(**values))

    async def set_summary(self, document_id: str, summary: Optional[str]) -> None:
        await self._s.execute(update(DocumentDB).where(DocumentDB.id == document_id).values(summary=summary))

    async def delete(self, document_id: str) -> None:
        await self._s.execute(delete(DocumentDB).where(DocumentDB.id == document_id))

    async def delete_in_scope(self, owner_user_id: str, scope_type: ScopeType, scope_id: str) -> list[Document]:
        stmt = (
            delete(DocumentDB)
            .where(
                DocumentDB.owner_user_id == owner_user_id,
                DocumentDB.scope_type == scope_type.value,
                DocumentDB.scope_id == scope_id,
            )
            .returning(DocumentDB)
        )
        return [_document(r) for r in (await self._s.execute(stmt)).scalars()]

    async def replace_pages(self, document_id: str, pages: Sequence[str]) -> None:
        await self._s.execute(delete(DocumentPageDB).where(DocumentPageDB.document_id == document_id))
        self._s.add_all(
            DocumentPageDB(id=str(uuid.uuid4()), document_id=document_id, page_number=i + 1, content=content)
            for i, content in enumerate(pages)
        )
        await self._s.flush()

    async def get_pages(self, document_id: str, start: int, end: int) -> list[DocumentPage]:
        stmt = (
            select(DocumentPageDB)
            .where(
                DocumentPageDB.document_id == document_id,
                DocumentPageDB.page_number >= start,
                DocumentPageDB.page_number <= end,
            )
            .order_by(DocumentPageDB.page_number)
        )
        return [
            DocumentPage(page_number=r.page_number, content=r.content) for r in (await self._s.execute(stmt)).scalars()
        ]

    async def replace_chunks(
        self, document_id: str, chunks: Sequence[tuple[str, dict]], vectors: Sequence[Sequence[float]]
    ) -> int:
        await self._s.execute(delete(DocumentChunkDB).where(DocumentChunkDB.document_id == document_id))
        self._s.add_all(
            DocumentChunkDB(
                id=str(uuid.uuid4()),
                document_id=document_id,
                chunk_index=i,
                text=chunk_text,
                metadata_json=metadata or None,
                embedding=list(vector),
                embedding_model=st.EMBEDDING_MODEL,
            )
            for i, ((chunk_text, metadata), vector) in enumerate(zip(chunks, vectors, strict=True))
        )
        await self._s.flush()
        return len(chunks)

    async def list_chunks(self, document_id: str) -> list[Chunk]:
        stmt = select(DocumentChunkDB).where(DocumentChunkDB.document_id == document_id).order_by(DocumentChunkDB.chunk_index)
        return [_chunk(r) for r in (await self._s.execute(stmt)).scalars()]

    async def get_chunk(self, document_id: str, chunk_id: str) -> Optional[Chunk]:
        stmt = select(DocumentChunkDB).where(DocumentChunkDB.id == chunk_id, DocumentChunkDB.document_id == document_id)
        row = (await self._s.execute(stmt)).scalar_one_or_none()
        return _chunk(row) if row else None

    async def update_chunk(self, chunk_id: str, text_: str, vector: Sequence[float]) -> None:
        await self._s.execute(
            update(DocumentChunkDB)
            .where(DocumentChunkDB.id == chunk_id)
            .values(text=text_, embedding=list(vector), embedding_model=st.EMBEDDING_MODEL)
        )

    async def search_chunks(
        self, viewer: Viewer, vector: Sequence[float], limit: int, document_ids: Optional[Sequence[str]] = None
    ) -> list[ScoredChunk]:
        # The visibility filter is applied after the HNSW scan; iterative
        # scanning keeps walking the graph until `limit` visible rows are
        # found, instead of returning fewer than asked (pgvector >= 0.8).
        await self._s.execute(text("SET LOCAL hnsw.iterative_scan = relaxed_order"))
        distance = DocumentChunkDB.embedding.cosine_distance(list(vector))
        stmt = (
            select(DocumentChunkDB, DocumentDB.title, distance.label("distance"))
            .join(DocumentDB, DocumentDB.id == DocumentChunkDB.document_id)
            .where(visibility_predicate(DocumentDB, viewer), DocumentDB.id.in_(_completed_document_ids()))
        )
        if document_ids is not None:
            stmt = stmt.where(DocumentDB.id.in_(list(document_ids)))
        stmt = stmt.order_by(distance).limit(limit)
        return [
            ScoredChunk(**_chunk(row).model_dump(), document_title=title, score=1.0 - float(dist))
            for row, title, dist in (await self._s.execute(stmt)).all()
        ]

    async def commit(self) -> None:
        await self._s.commit()


class SQLAlchemyIngestionJobRepository(IngestionJobRepositoryPort):
    def __init__(self, session: AsyncSession) -> None:
        self._s = session

    async def create(self, job: IngestionJob) -> IngestionJob:
        row = IngestionJobDB(
            id=job.id,
            owner_user_id=job.owner_user_id,
            document_id=job.document_id,
            blob_key=job.blob_key,
            original_filename=job.original_filename,
            content_type=job.content_type,
            size_bytes=job.size_bytes,
            scope_type=job.scope_type.value,
            scope_id=job.scope_id,
            status=job.status.value,
        )
        self._s.add(row)
        await self._s.flush()
        return _job(row)

    async def get(self, job_id: str) -> Optional[IngestionJob]:
        row = await self._s.get(IngestionJobDB, job_id)
        return _job(row) if row else None

    async def list_for_owner(self, owner_user_id: str, ids: Sequence[str]) -> list[IngestionJob]:
        if not ids:
            return []
        stmt = select(IngestionJobDB).where(
            IngestionJobDB.owner_user_id == owner_user_id, IngestionJobDB.id.in_(list(ids))
        )
        return [_job(r) for r in (await self._s.execute(stmt)).scalars()]

    async def latest_for_documents(self, document_ids: Sequence[str]) -> dict[str, IngestionJob]:
        if not document_ids:
            return {}
        stmt = (
            select(IngestionJobDB)
            .where(IngestionJobDB.document_id.in_(list(document_ids)))
            .order_by(IngestionJobDB.document_id, IngestionJobDB.created_at.desc())
            .ext(distinct_on(IngestionJobDB.document_id))
        )
        return {r.document_id: _job(r) for r in (await self._s.execute(stmt)).scalars()}

    async def update(
        self,
        job_id: str,
        *,
        status: JobStatus,
        error: Optional[str] = None,
        document_id: Optional[str] = None,
        chunk_count: Optional[int] = None,
        vector_count: Optional[int] = None,
    ) -> None:
        values: dict = {"status": status.value, "error": error}
        if document_id is not None:
            values["document_id"] = document_id
        if chunk_count is not None:
            values["chunk_count"] = chunk_count
        if vector_count is not None:
            values["vector_count"] = vector_count
        if status.is_terminal:
            values["completed_at"] = datetime.datetime.now(datetime.timezone.utc)
        await self._s.execute(update(IngestionJobDB).where(IngestionJobDB.id == job_id).values(**values))

    async def stale_pending(self, older_than_hours: int) -> list[IngestionJob]:
        cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=older_than_hours)
        stmt = select(IngestionJobDB).where(
            IngestionJobDB.status == JobStatus.PENDING.value, IngestionJobDB.created_at < cutoff
        )
        return [_job(r) for r in (await self._s.execute(stmt)).scalars()]

    async def delete(self, job_id: str) -> None:
        await self._s.execute(delete(IngestionJobDB).where(IngestionJobDB.id == job_id))

    async def commit(self) -> None:
        await self._s.commit()
