from typing import Optional

from dependency_injector.wiring import Provide, inject
from fastapi import APIRouter, Depends, Query

from knowledge_service.api.schemas import (
    ChunkList,
    ChunkOut,
    DocumentDetail,
    DocumentItem,
    DocumentList,
    DownloadOut,
    PageList,
    PageOut,
    SummaryOut,
    UpdateChunkRequest,
)
from knowledge_service.container import Container
from knowledge_service.services.documents import DocumentService
from knowledge_service.services.visibility import Viewer
from knowledge_service.types import ScopeType
from knowledge_service.identity import Principal, current_principal

router = APIRouter(prefix="/documents", tags=["documents"])
Service = Depends(Provide[Container.document_service])


def viewer(principal: Principal = Depends(current_principal)) -> Viewer:
    return Viewer.of(principal.record)


@router.get("", response_model=DocumentList)
@inject
async def list_documents(
    scope_type: Optional[ScopeType] = Query(None),
    scope_id: Optional[str] = Query(None),
    ids: Optional[str] = Query(None, description="Comma-separated document ids"),
    v: Viewer = Depends(viewer),
    service: DocumentService = Service,
) -> DocumentList:
    id_list = [i for i in ids.split(",") if i] if ids is not None else None
    rows = await service.list_documents(v, scope_type=scope_type, scope_id=scope_id, ids=id_list)
    return DocumentList(documents=[DocumentItem.of(d, j, v) for d, j in rows])


@router.get("/search", response_model=DocumentList)
@inject
async def search_documents(
    q: str = Query(..., min_length=1, max_length=255),
    limit: int = Query(10, ge=1, le=50),
    v: Viewer = Depends(viewer),
    service: DocumentService = Service,
) -> DocumentList:
    """Title search, for @-mention autocomplete."""
    rows = await service.search_titles(v, q, limit)
    return DocumentList(documents=[DocumentItem.of(d, j, v) for d, j in rows])


@router.get("/{document_id}", response_model=DocumentDetail)
@inject
async def get_document(document_id: str, v: Viewer = Depends(viewer), service: DocumentService = Service) -> DocumentDetail:
    doc, job = await service.detail(document_id, v)
    return DocumentDetail.of(doc, job, v)


@router.delete("/{document_id}", status_code=204)
@inject
async def delete_document(document_id: str, v: Viewer = Depends(viewer), service: DocumentService = Service) -> None:
    await service.delete(document_id, v)


@router.get("/{document_id}/summary", response_model=SummaryOut)
@inject
async def get_summary(document_id: str, v: Viewer = Depends(viewer), service: DocumentService = Service) -> SummaryOut:
    doc, _ = await service.detail(document_id, v)
    return SummaryOut(document_id=doc.id, summary=doc.summary)


@router.get("/{document_id}/pages/{page_number}", response_model=PageList)
@inject
async def get_page(
    document_id: str, page_number: int, v: Viewer = Depends(viewer), service: DocumentService = Service
) -> PageList:
    pages = await service.pages(document_id, v, page_number, page_number)
    return PageList(document_id=document_id, pages=[PageOut(**p.model_dump()) for p in pages], total=len(pages))


@router.get("/{document_id}/pages", response_model=PageList)
@inject
async def get_pages(
    document_id: str,
    start: int = Query(..., ge=1),
    end: int = Query(..., ge=1),
    v: Viewer = Depends(viewer),
    service: DocumentService = Service,
) -> PageList:
    pages = await service.pages(document_id, v, start, end)
    return PageList(document_id=document_id, pages=[PageOut(**p.model_dump()) for p in pages], total=len(pages))


@router.get("/{document_id}/chunks", response_model=ChunkList)
@inject
async def list_chunks(document_id: str, v: Viewer = Depends(viewer), service: DocumentService = Service) -> ChunkList:
    chunks = await service.chunks(document_id, v)
    return ChunkList(document_id=document_id, chunks=[ChunkOut.of(c) for c in chunks], total=len(chunks))


@router.patch("/{document_id}/chunks/{chunk_id}", response_model=ChunkOut)
@inject
async def update_chunk(
    document_id: str,
    chunk_id: str,
    body: UpdateChunkRequest,
    v: Viewer = Depends(viewer),
    service: DocumentService = Service,
) -> ChunkOut:
    """Edit a chunk's text; it is re-embedded before the change is saved."""
    return ChunkOut.of(await service.update_chunk(document_id, chunk_id, body.text, v))


@router.get("/{document_id}/download", response_model=DownloadOut)
@inject
async def download(
    document_id: str, principal: Principal = Depends(current_principal), service: DocumentService = Service
) -> DownloadOut:
    doc, url = await service.download_url(document_id, Viewer.of(principal.record), for_service=principal.via_service)
    return DownloadOut(url=url, filename=doc.original_filename)
