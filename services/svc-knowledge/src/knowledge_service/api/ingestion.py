from dependency_injector.wiring import Provide, inject
from fastapi import APIRouter, Depends, Query

from knowledge_service.api.documents import viewer
from knowledge_service.api.schemas import JobList, JobOut, UploadRequest, UploadResponse
from knowledge_service.container import Container
from knowledge_service.exceptions import NotFoundError
from knowledge_service.services.ingestion import IngestionService
from knowledge_service.services.visibility import Viewer

router = APIRouter(prefix="/ingestion", tags=["ingestion"])
Service = Depends(Provide[Container.ingestion_service])


@router.post("/upload", response_model=UploadResponse, status_code=201)
@inject
async def request_upload(body: UploadRequest, v: Viewer = Depends(viewer), service: IngestionService = Service) -> UploadResponse:
    """Step 1: a presigned PUT URL for the file. PUT the bytes, then confirm."""
    job, url = await service.request_upload(
        v,
        filename=body.filename,
        content_type=body.content_type,
        size_bytes=body.size_bytes,
        scope_type=body.scope_type,
        scope_id=body.scope_id,
    )
    return UploadResponse(job_id=job.id, upload_url=url, content_type=body.content_type)


@router.post("/{job_id}/confirm", response_model=JobOut)
@inject
async def confirm_upload(job_id: str, v: Viewer = Depends(viewer), service: IngestionService = Service) -> JobOut:
    """Step 2: the bytes are stored; create the document and queue it."""
    return JobOut.of(await service.confirm(job_id, v))


@router.get("/jobs", response_model=JobList)
@inject
async def list_jobs(
    ids: str = Query(..., description="Comma-separated job ids"),
    v: Viewer = Depends(viewer),
    service: IngestionService = Service,
) -> JobList:
    """Poll several uploads at once; unknown or foreign ids are omitted."""
    id_list = [i for i in ids.split(",") if i][:50]
    return JobList(jobs=[JobOut.of(j) for j in await service.jobs(v, id_list)])


@router.get("/jobs/{job_id}", response_model=JobOut)
@inject
async def get_job(job_id: str, v: Viewer = Depends(viewer), service: IngestionService = Service) -> JobOut:
    jobs = await service.jobs(v, [job_id])
    if not jobs:
        raise NotFoundError("Upload not found")
    return JobOut.of(jobs[0])
