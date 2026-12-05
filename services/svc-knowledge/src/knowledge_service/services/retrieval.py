"""Document retrieval shared by the signed API and the Documents MCP server."""

from typing import Any, Optional

from knowledge_service.config import settings as st
from knowledge_service.exceptions import NotFoundError
from knowledge_service.services.documents import DocumentService
from knowledge_service.services.visibility import Viewer
from knowledge_service.types import Document

MAX_PAGES_PER_CALL = 30
MAX_CHARS_PER_CALL = 60_000


async def _resolve(service: DocumentService, viewer: Viewer, id_or_name: str) -> Optional[Document]:
    try:
        return await service.require_visible(id_or_name, viewer)
    except NotFoundError:  # not an id (or not visible): try it as a title
        return await service.find_by_title(viewer, id_or_name)


async def retrieve_relevant_documents(service: DocumentService, viewer: Viewer, query: str) -> list[dict[str, Any]]:
    hits = await service.search(viewer, query, st.SEARCH_TOP_K)
    return [
        {
            "document_id": h.document_id,
            "document_title": h.document_title,
            "chunk_index": h.chunk_index,
            "text": h.text,
            "score": round(h.score, 4),
        }
        for h in hits
    ]


async def get_document_summary(service: DocumentService, viewer: Viewer, document_id_or_name: str) -> Optional[str]:
    doc = await _resolve(service, viewer, document_id_or_name)
    return doc.summary if doc else None


async def get_document_pages(
    service: DocumentService,
    viewer: Viewer,
    document_id_or_name: str,
    page_number: Optional[int] = None,
    start_page: Optional[int] = None,
    end_page: Optional[int] = None,
) -> dict[str, Any]:
    doc = await _resolve(service, viewer, document_id_or_name)
    if doc is None:
        return {"error": "Document not found", "pages": []}
    if page_number is not None:
        start, end = page_number, page_number
    else:
        start = start_page or 1
        end = end_page or (start + MAX_PAGES_PER_CALL - 1)
    end = min(end, start + MAX_PAGES_PER_CALL - 1)
    pages = await service.pages(doc.id, viewer, start, end)
    out, used, truncated = [], 0, False
    for page in pages:
        if used + len(page.content) > MAX_CHARS_PER_CALL and out:
            truncated = True
            break
        out.append({"page_number": page.page_number, "content": page.content})
        used += len(page.content)
    result: dict[str, Any] = {"document_id": doc.id, "title": doc.title, "total_pages": doc.total_pages, "pages": out}
    if out and page_number is None:
        last = out[-1]["page_number"]
        wanted_end = end_page if end_page is not None else (doc.total_pages or last)
        if truncated or last < wanted_end:
            result["next_page"] = last + 1
    return result


async def search_documents_by_title(service: DocumentService, viewer: Viewer, query: str) -> list[dict[str, Any]]:
    rows = await service.search_titles(viewer, query, 20)
    return [
        {"id": d.id, "title": d.title, "total_pages": d.total_pages or 0, "status": j.status.value if j else None}
        for d, j in rows
    ]
