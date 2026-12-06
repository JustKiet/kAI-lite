"""The ingestion pipeline: extract → pages → chunks → vectors → summary.

Replaces agensus' Step Functions + Lambda + SQS chain (`aws/workers/extract`,
`aws/lambdas/transform`, `aws/lambdas/load`) with one consumer step per job:

* Status advances EXTRACTING → CHUNKING → EMBEDDING → SUMMARIZING → COMPLETED,
  each committed so a polling client sees progress.
* Pages, chunks and vectors are written in one transaction, replacing any
  previous ones, so a redelivered job never duplicates rows.
* Any failure ends the job as FAILED with its reason. agensus never set
  FAILED, so a broken upload sat "in progress" forever.
* A summary failure does not fail the document: it is searchable without one.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_service.adapters.sqlalchemy_repositories import (
    SQLAlchemyDocumentRepository,
    SQLAlchemyIngestionJobRepository,
)
from knowledge_service.config import settings as st
from knowledge_service.ports.models import EmbedderPort, ExtractorPort, SummarizerPort
from knowledge_service.ports.storage import ObjectStoragePort
from knowledge_service.services.chunker import MarkdownChunker
from knowledge_service.types import JobStatus

logger = logging.getLogger(__name__)

_MAX_ERROR_CHARS = 500


class IngestionPipeline:
    def __init__(
        self,
        session_factory: Callable[[], AsyncSession],
        storage: ObjectStoragePort,
        extractor: ExtractorPort,
        embedder: EmbedderPort,
        summarizer: SummarizerPort | None,
        chunker: MarkdownChunker | None = None,
    ) -> None:
        self._sessions = session_factory
        self._storage = storage
        self._extractor = extractor
        self._embedder = embedder
        self._summarizer = summarizer
        self._chunker = chunker or MarkdownChunker()

    async def _status(self, job_id: str, status: JobStatus, **fields) -> None:
        async with self._sessions() as session:
            jobs = SQLAlchemyIngestionJobRepository(session)
            await jobs.update(job_id, status=status, **fields)
            await jobs.commit()

    async def process(self, job_id: str) -> bool:
        """Run one job. True when it ended COMPLETED (or already had)."""
        async with self._sessions() as session:
            job = await SQLAlchemyIngestionJobRepository(session).get(job_id)
            doc = await SQLAlchemyDocumentRepository(session).get(job.document_id) if job and job.document_id else None
        if job is None or doc is None:
            logger.warning("Ingestion job %s has no document (deleted meanwhile?); dropping", job_id)
            return False
        if job.status == JobStatus.COMPLETED:
            return True  # a redelivery of finished work
        if job.status == JobStatus.FAILED:
            return False  # retry the dead-letter handoff for a terminal job
        try:
            await self._run(job_id, doc.id, doc.title, doc.blob_key, doc.original_filename, doc.content_type)
            return True
        except Exception as exc:  # noqa: BLE001 — every failure is recorded on the job
            logger.exception("Ingestion failed for job %s", job_id)
            await self._status(job_id, JobStatus.FAILED, error=_describe(exc))
            return False

    async def _run(
        self, job_id: str, document_id: str, title: str, blob_key: str, filename: str, content_type: str | None
    ) -> None:
        await self._status(job_id, JobStatus.EXTRACTING)
        data = await self._storage.read(blob_key)
        extracted = await asyncio.wait_for(
            asyncio.to_thread(self._extractor.extract, data, filename, content_type),
            timeout=st.EXTRACT_TIMEOUT_SECONDS,
        )

        await self._status(job_id, JobStatus.CHUNKING)
        chunks = self._chunker.chunk(extracted.text)
        if not chunks:
            raise ValueError("The document produced no text to index")

        await self._status(job_id, JobStatus.EMBEDDING)
        vectors = await self._embedder.embed([text for text, _ in chunks])

        async with self._sessions() as session:
            docs = SQLAlchemyDocumentRepository(session)
            await docs.replace_pages(document_id, extracted.pages)
            await docs.set_extraction(document_id, total_pages=len(extracted.pages), document_type=extracted.document_type)
            count = await docs.replace_chunks(document_id, chunks, vectors)
            await docs.commit()

        if self._summarizer is not None:
            await self._status(job_id, JobStatus.SUMMARIZING, chunk_count=count, vector_count=len(vectors))
            try:
                summary = await self._summarizer.summarize(title, extracted.text)
                async with self._sessions() as session:
                    docs = SQLAlchemyDocumentRepository(session)
                    await docs.set_summary(document_id, summary or None)
                    await docs.commit()
            except Exception:  # noqa: BLE001
                logger.warning("Summary failed for document %s; continuing without one", document_id, exc_info=True)

        await self._status(job_id, JobStatus.COMPLETED, chunk_count=count, vector_count=len(vectors))


def _describe(exc: Exception) -> str:
    if isinstance(exc, asyncio.TimeoutError):
        return f"Extraction took longer than {int(st.EXTRACT_TIMEOUT_SECONDS)}s"
    message = str(exc) or type(exc).__name__
    return message[:_MAX_ERROR_CHARS]
