"""Dependency-injection container."""

from dependency_injector import containers, providers
from kai_queue import Broker

from knowledge_service.adapters.extractor import MarkItDownExtractor
from knowledge_service.adapters.ocr import build_ocr
from knowledge_service.adapters.http_scope_access import HttpScopeAccess
from knowledge_service.adapters.litellm_models import LiteLLMEmbedder, LiteLLMSummarizer, build_client
from knowledge_service.adapters.jetstream_ingestion import IngestionConsumer, JetStreamIngestionQueue
from knowledge_service.adapters.s3_storage import S3ObjectStorage
from knowledge_service.adapters.sqlalchemy_repositories import (
    SQLAlchemyDocumentRepository,
    SQLAlchemyIngestionJobRepository,
)
from knowledge_service.config import settings as st
from knowledge_service.db.session import async_session, get_current_session
from knowledge_service.identity import Authenticator, ServiceIdentity
from knowledge_service.services.documents import DocumentService
from knowledge_service.services.ingestion import IngestionService
from knowledge_service.services.pipeline import IngestionPipeline


class Container(containers.DeclarativeContainer):
    wiring_config = containers.WiringConfiguration(
        modules=[
            "knowledge_service.api.documents",
            "knowledge_service.api.ingestion",
            "knowledge_service.api.internal",
        ]
    )

    identity = providers.Singleton(ServiceIdentity, st.INTERNAL_SIGNING_KEY, st.SERVICE_NAME)
    authenticator = providers.Singleton(Authenticator, identity=identity, base_url=st.IDENTITY_SERVICE_URL)

    session = providers.Callable(get_current_session)
    document_repository = providers.Factory(SQLAlchemyDocumentRepository, session=session)
    job_repository = providers.Factory(SQLAlchemyIngestionJobRepository, session=session)

    storage = providers.Singleton(S3ObjectStorage)
    llm_client = providers.Singleton(build_client)
    embedder = providers.Singleton(LiteLLMEmbedder, client=llm_client)
    summarizer = (
        providers.Singleton(LiteLLMSummarizer, client=llm_client) if st.SUMMARY_ENABLED else providers.Object(None)
    )
    ocr = providers.Singleton(build_ocr, st.OCR_ENGINE)
    extractor = providers.Singleton(MarkItDownExtractor, ocr=ocr)
    scope_access = providers.Singleton(HttpScopeAccess, identity=identity)
    broker = providers.Singleton(Broker, st.NATS_URL, st.NATS_USER, st.NATS_PASSWORD, "knowledge")
    ingestion_queue = providers.Singleton(JetStreamIngestionQueue, broker=broker)

    document_service = providers.Factory(
        DocumentService, documents=document_repository, jobs=job_repository, storage=storage, embedder=embedder
    )
    ingestion_service = providers.Factory(
        IngestionService,
        documents=document_repository,
        jobs=job_repository,
        storage=storage,
        scopes=scope_access,
        queue=ingestion_queue,
    )

    pipeline = providers.Singleton(
        IngestionPipeline,
        session_factory=providers.Object(async_session),
        storage=storage,
        extractor=extractor,
        embedder=embedder,
        summarizer=summarizer,
    )
    ingestion_consumer = providers.Singleton(IngestionConsumer, process=pipeline.provided.process, broker=broker)
