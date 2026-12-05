import asyncio
import logging
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from knowledge_service.adapters.s3_storage import ensure_bucket
from knowledge_service.adapters.sqlalchemy_repositories import (
    SQLAlchemyDocumentRepository,
    SQLAlchemyIngestionJobRepository,
)
from knowledge_service.api import documents, health, ingestion, internal
from knowledge_service.config import settings as st
from knowledge_service.container import Container
from knowledge_service.db.session import async_session, db_session_middleware
from knowledge_service.exceptions import (
    ConflictError,
    ForbiddenError,
    InvalidRequestError,
    NotFoundError,
    PayloadTooLargeError,
    UnsupportedMediaError,
    UpstreamError,
)
from knowledge_service.services.ingestion import IngestionService

logger = logging.getLogger(__name__)

async def _sweep_abandoned_uploads(container: Container) -> None:
    async with async_session() as session:
        service = IngestionService(
            SQLAlchemyDocumentRepository(session),
            SQLAlchemyIngestionJobRepository(session),
            container.storage(),
            container.scope_access(),
            container.ingestion_queue(),
        )
        swept = await service.sweep_abandoned()
    if swept:
        logger.info("Removed %d abandoned upload(s)", swept)


async def _warn_on_stale_embeddings() -> None:
    from knowledge_service.db.session import async_session
    from knowledge_service.reindex import count_stale

    async with async_session() as session:
        stale = await count_stale(session)
    if stale:
        logger.warning(
            "%d chunks were embedded with another model than %s; search mixes them until "
            "they are re-embedded: `python -m knowledge_service.reindex`",
            stale,
            st.EMBEDDING_MODEL,
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    container: Container = app.state.container
    try:
        ensure_bucket(container.storage().client, st.S3_BUCKET_NAME)
    except Exception:  # noqa: BLE001 — the API still serves reads
        logger.warning("Could not ensure the %r bucket", st.S3_BUCKET_NAME, exc_info=True)
    try:
        await _sweep_abandoned_uploads(container)
    except Exception:  # noqa: BLE001
        logger.warning("Abandoned-upload sweep failed", exc_info=True)
    try:
        await _warn_on_stale_embeddings()
    except Exception:  # noqa: BLE001
        logger.warning("Could not check embeddings against EMBEDDING_MODEL", exc_info=True)

    consumer_task = None
    if st.RUN_INGESTION_CONSUMER_INLINE:
        consumer_task = asyncio.create_task(container.ingestion_consumer().run())
        logger.info("Ingestion consumer running inline (dev mode).")
    logger.info("Knowledge service started on %s:%s", st.HTTP_HOST, st.HTTP_PORT)
    try:
        yield
    finally:
        if consumer_task is not None:
            consumer_task.cancel()
            try:
                await consumer_task
            except asyncio.CancelledError:
                pass
            await container.ingestion_consumer().close()
        await container.ingestion_queue().close()
        await container.scope_access().aclose()
        await app.state.authenticator.aclose()


def _error(status: int, detail: object) -> JSONResponse:
    return JSONResponse(status_code=status, content={"detail": detail})


def create_app() -> FastAPI:
    container = Container()
    app = FastAPI(title="svc-knowledge", lifespan=lifespan)
    app.state.container = container
    app.state.authenticator = container.authenticator()

    app.add_middleware(
        CORSMiddleware,
        allow_origins=st.CORS_ALLOW_ORIGINS,
        allow_credentials=True,
        allow_methods=st.CORS_ALLOW_METHODS,
        allow_headers=st.CORS_ALLOW_HEADERS,
    )
    app.middleware("http")(db_session_middleware)

    app.include_router(health.router)
    app.include_router(documents.router)
    app.include_router(ingestion.router)
    app.include_router(internal.router)

    for exc_type, status in (
        (NotFoundError, 404),
        (ForbiddenError, 403),
        (InvalidRequestError, 400),
        (UnsupportedMediaError, 415),
        (ConflictError, 409),
        (UpstreamError, 502),
    ):
        app.add_exception_handler(exc_type, lambda _r, e, s=status: _error(s, str(e)))

    @app.exception_handler(PayloadTooLargeError)
    async def _too_large(_: Request, exc: PayloadTooLargeError) -> JSONResponse:
        return _error(413, exc.detail)

    return app


app = create_app()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    uvicorn.run("knowledge_service.main:app", host=st.HTTP_HOST, port=st.HTTP_PORT)


if __name__ == "__main__":
    main()
