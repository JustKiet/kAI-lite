"""Signed acting-user routes for Chat, Conversation, the worker, and the MCP gateway."""

from typing import Any

from dependency_injector.wiring import Provide, inject
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from knowledge_service.api.schemas import DocumentItem
from knowledge_service.container import Container
from knowledge_service.identity import Principal, current_principal
from knowledge_service.services import retrieval
from knowledge_service.services.documents import DocumentService
from knowledge_service.services.visibility import Viewer
from knowledge_service.types import JobStatus, ScopeType

router = APIRouter(prefix="/internal", tags=["internal"])
Service = Depends(Provide[Container.document_service])


async def service_viewer(principal: Principal = Depends(current_principal)) -> Viewer:
    if not principal.via_service:
        raise HTTPException(status_code=403, detail="Service identity required")
    return Viewer.of(principal.record)


class DocumentStatus(BaseModel):
    id: str
    title: str
    status: JobStatus | None = None


class DocumentStatusList(BaseModel):
    documents: list[DocumentStatus]


@router.get("/documents/status", response_model=DocumentStatusList)
@inject
async def document_status(
    ids: str = Query(...), v: Viewer = Depends(service_viewer), service: DocumentService = Service
) -> DocumentStatusList:
    """Readiness of documents the user can see (chat-service's mention gate)."""
    id_list = [i for i in ids.split(",") if i][:50]
    rows = await service.list_documents(v, ids=id_list)
    return DocumentStatusList(
        documents=[DocumentStatus(id=d.id, title=d.title, status=j.status if j else None) for d, j in rows]
    )


@router.get("/documents/by-title", response_model=DocumentItem)
@inject
async def by_title(
    title: str = Query(..., min_length=1, max_length=255), v: Viewer = Depends(service_viewer), service: DocumentService = Service
) -> DocumentItem:
    """Exact title match, for `@name` mentions typed without autocomplete."""
    doc = await service.find_by_title(v, title)
    if doc is None:
        raise HTTPException(status_code=404, detail="No document with that title")
    detail_doc, job = await service.detail(doc.id, v)
    return DocumentItem.of(detail_doc, job, v)


class RetrievalQuery(BaseModel):
    query: str


class DocumentReference(BaseModel):
    document_id_or_name: str


class RetrievalPageRange(DocumentReference):
    page_number: int | None = None
    start_page: int | None = None
    end_page: int | None = None


@router.post("/documents/retrieval/semantic")
@inject
async def semantic_search(
    body: RetrievalQuery, v: Viewer = Depends(service_viewer), service: DocumentService = Service
) -> list[dict[str, Any]]:
    return await retrieval.retrieve_relevant_documents(service, v, body.query)


@router.post("/documents/retrieval/summary")
@inject
async def retrieval_summary(
    body: DocumentReference, v: Viewer = Depends(service_viewer), service: DocumentService = Service
) -> str | None:
    return await retrieval.get_document_summary(service, v, body.document_id_or_name)


@router.post("/documents/retrieval/pages")
@inject
async def retrieval_pages(
    body: RetrievalPageRange, v: Viewer = Depends(service_viewer), service: DocumentService = Service
) -> dict[str, Any]:
    return await retrieval.get_document_pages(
        service, v, body.document_id_or_name, body.page_number, body.start_page, body.end_page
    )


@router.post("/documents/retrieval/titles")
@inject
async def retrieval_titles(
    body: RetrievalQuery, v: Viewer = Depends(service_viewer), service: DocumentService = Service
) -> list[dict[str, Any]]:
    return await retrieval.search_documents_by_title(service, v, body.query)


class DeletedCount(BaseModel):
    deleted: int


@router.delete("/documents", response_model=DeletedCount)
@inject
async def delete_scope(
    scope_type: ScopeType = Query(...),
    scope_id: str = Query(...),
    v: Viewer = Depends(service_viewer),
    service: DocumentService = Service,
) -> DeletedCount:
    """A deleted conversation or project takes its uploads with it."""
    return DeletedCount(deleted=await service.delete_scope(v, scope_type, scope_id))
