import json
import logging
from typing import Annotated
from urllib.parse import quote_plus

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

logger = logging.getLogger(__name__)


class Settings(BaseSettings):
    """Configuration for the knowledge service."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", env_ignore_empty=True, extra="ignore")

    # --- HTTP API ---
    HTTP_HOST: str = "0.0.0.0"
    HTTP_PORT: int = 8004

    # --- Postgres (database `knowledge`, with the pgvector extension) ---
    POSTGRES_DRIVER: str = "postgresql+asyncpg"
    POSTGRES_USER: str = "knowledge"
    POSTGRES_PASSWORD: str = ""
    POSTGRES_HOST: str = "localhost"
    POSTGRES_PORT: int = 5433
    POSTGRES_DB: str = "knowledge"
    SQLALCHEMY_ECHO: bool = False
    DB_POOL_SIZE: int = 10
    DB_MAX_OVERFLOW: int = 10
    DB_POOL_TIMEOUT: float = 30.0
    DB_POOL_RECYCLE: int = 1_800

    # --- S3-compatible storage for uploaded originals ---
    S3_ENDPOINT: str = "localhost:8333"
    S3_PUBLIC_ENDPOINT: str = "localhost:8333"
    S3_WORKER_ENDPOINT: str = ""
    S3_ACCESS_KEY: str = ""
    S3_SECRET_KEY: str = ""
    S3_BUCKET_NAME: str = "knowledge"
    S3_REGION: str = "us-east-1"
    S3_SECURE: bool = False
    PRESIGNED_URL_TTL_SECONDS: int = 900

    # --- Ingestion ---
    QUEUE_PROVIDER: str = "nats"
    RABBITMQ_URL: str = ""
    NATS_URL: str = "nats://localhost:4222"
    NATS_USER: str = ""
    NATS_PASSWORD: str = ""
    INGESTION_QUEUE: str = "ingestion_queue"
    INGESTION_PREFETCH: int = 2
    # Dev convenience: run the ingestion consumer inside the API process. Set
    # false where `python -m knowledge_service.ingestion` runs separately.
    RUN_INGESTION_CONSUMER_INLINE: bool = True
    INGESTION_MAX_FILE_BYTES: int = 104_857_600  # 100 MiB per file
    # Conversation uploads are also copied into the conversation's sandbox, so
    # their total is capped across Knowledge, Conversation, and the worker.
    CONVERSATION_UPLOAD_BYTES_LIMIT: int = 209_715_200  # 200 MiB
    EXTRACT_TIMEOUT_SECONDS: float = 300.0
    # Uploads never confirmed are swept after this long.
    PENDING_UPLOAD_TTL_HOURS: int = 24

    # --- Model calls (all through LiteLLM, OpenAI-compatible) ---
    LITELLM_BASE_URL: str = "http://localhost:4000"
    LITELLM_API_KEY: str = "sk-placeholder"
    # Fixed by the schema (vector(1024)). voyage-3-large is 1024-d natively;
    # OpenAI text-embedding-3-* are truncated to it with `dimensions`.
    # The LiteLLM route; changing it means re-embedding every chunk.
    EMBEDDING_MODEL: str = "voyage-3-large"
    # Send document/query input types (None: by model family — Voyage, Cohere).
    EMBEDDING_INPUT_TYPE: bool | None = None

    # --- OCR for scanned PDFs (ports/ocr.py; no engine ships yet) ---
    OCR_ENGINE: str = "none"
    OCR_LANGUAGES: list[str] = ["eng"]
    # A PDF page with less text than this is treated as an image and OCR'd.
    OCR_MIN_TEXT_CHARS: int = 20
    OCR_RENDER_DPI: int = 200
    EMBEDDING_DIM: int = 1024
    EMBEDDING_BATCH_SIZE: int = 64
    SUMMARY_ENABLED: bool = True
    SUMMARY_MODEL: str = "gpt-4o-mini"
    # Characters of document text per summarization window, and the most
    # windows summarized before the partial summaries are combined.
    SUMMARY_WINDOW_CHARS: int = 48_000
    SUMMARY_MAX_WINDOWS: int = 8

    # --- Search ---
    SEARCH_TOP_K: int = 5

    # --- Other services ---
    CONVERSATION_SERVICE_URL: str = "http://localhost:8001"

    # --- Auth (Authelia bearer validation is delegated to svc-identity) ---
    IDENTITY_SERVICE_URL: str = "http://localhost:8003"
    INTERNAL_SIGNING_KEY: str = ""
    SERVICE_NAME: str = "svc-knowledge"

    # --- CORS ---
    # The desktop app's origins: its web build, and the packaged Tauri app
    # (tauri://localhost on Linux/macOS, http://tauri.localhost on Windows).
    # Production: set CORS_ALLOW_ORIGINS='["https://your-app-origin"]'.
    CORS_ALLOW_ORIGINS: Annotated[list[str], NoDecode] = [
        "http://localhost:1420", "tauri://localhost", "http://tauri.localhost"
    ]
    CORS_ALLOW_METHODS: list[str] = ["*"]
    CORS_ALLOW_HEADERS: list[str] = ["*"]

    @field_validator("CORS_ALLOW_ORIGINS", mode="before")
    @classmethod
    def parse_origins(cls, value):
        if isinstance(value, str):
            if value.lstrip().startswith("["):
                return json.loads(value)
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @property
    def database_url(self) -> str:
        return (
            f"{self.POSTGRES_DRIVER}://{self.POSTGRES_USER}:{quote_plus(str(self.POSTGRES_PASSWORD))}@"
            f"{self.POSTGRES_HOST}:{self.POSTGRES_PORT}/{self.POSTGRES_DB}"
        )


settings = Settings()
