from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Configuration settings for the agent worker."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- RabbitMQ (input work queue + checkpoint queue) ---
    WORKER_AMQP_URL: str = ""
    QUEUE_HOST: str = "localhost"
    QUEUE_PORT: int = 5672
    QUEUE_USER: str = "guest"
    QUEUE_PASSWORD: str = "guest"
    QUEUE_VHOST: str = "/"
    LLM_QUEUE: str = "llm_queue"
    CHECKPOINT_QUEUE: str = "checkpoint_queue"

    # --- Redis (Pub/Sub event streaming to clients) ---
    REDIS_URL: str = "redis://localhost:6379/0"
    EVENT_CHANNEL_PREFIX: str = "llm:events:"
    # Per-run stream bounds. MAXLEN must stay well above the events one run can
    # emit, or a reader that falls behind would have entries trimmed from under it.
    # TTL keeps a finished run replayable for a reconnecting client. A client
    # that opens a chat mid-run replays it from the first event, so a trimmed
    # head would show a reply with its start missing: sized for a run that uses
    # all of RUN_TIME_LIMIT_SECONDS (~1,100 events seen for a short run).
    EVENT_STREAM_MAXLEN: int = 50_000
    EVENT_STREAM_TTL_SECONDS: int = 3_600
    # Pub/Sub loses events published before a reader attaches; streams do not.
    # Set true only to fall back to the legacy transport.
    USE_PUBSUB_EVENTS: bool = False
    # Control channel: chat-service publishes {"run_id": ...} here when the user
    # stops a run (POST /chat/runs/{run_id}/cancel). A client going away does
    # NOT stop it: runs carry on in the background.
    CANCEL_CHANNEL: str = "llm:cancel"
    # The longest a run may take once a worker picks it up. Since nobody
    # watching is no longer a reason to stop, this is what reclaims a run that
    # never ends. It stops like Stop does: the partial reply is kept, with
    # stop_reason "timeout".
    RUN_TIME_LIMIT_SECONDS: float = 1_800.0

    # --- Concurrency ---
    # Inference is almost entirely I/O-bound (waiting on model tokens), so one
    # process can host many runs. This bounds BOTH the RabbitMQ prefetch and an
    # explicit semaphore — raising it multiplies per-process capacity, at the
    # cost of memory per concurrent run (much higher when USE_SANDBOX is on).
    WORKER_CONCURRENCY: int = 8
    # On shutdown, how long to let in-flight runs finish before cancelling them.
    # Cancelled runs are left unacked, so RabbitMQ redelivers them.
    WORKER_DRAIN_SECONDS: float = 30.0

    # --- History replay bounds ---
    # Replaying an unbounded conversation makes cost grow quadratically and
    # eventually exceeds the context window, permanently breaking the thread.
    # 0 disables the limit (not recommended).
    HISTORY_MAX_MESSAGES: int = 40
    # Persisted tool results are usually the bulk of a long context; clip them
    # harder than prose. 0 disables truncation.
    HISTORY_TOOL_RESULT_MAX_CHARS: int = 4_000
    # How long to wait for earlier turns to finish materializing before replaying
    # history. Guards against a fast follow-up reading a transcript missing the
    # previous reply. On timeout the run proceeds anyway — an incomplete
    # transcript beats refusing to answer. 0 disables the wait.
    PRIOR_TURN_WAIT_SECONDS: float = 5.0

    # --- LLM access (via the LiteLLM proxy, OpenAI-compatible) ---
    LITELLM_BASE_URL: str = "http://localhost:4000"
    LITELLM_API_KEY: str = "sk-placeholder"
    MODEL: str = "gpt-4o-mini"
    SYSTEM_PROMPT: str = "You are a helpful assistant."
    # Named in the constitution ("You are an AI assistant that is part of …").
    ASSISTANT_PRODUCT_NAME: str = "kAI"
    # The model catalog (agent-service GET /models) gates per-model parameters.
    MODEL_CATALOG_TTL_SECONDS: float = 300.0

    # --- Conversation history + blob microservice ---
    # Also the target for artifact byte uploads (POST /blobs).
    CONVERSATION_SERVICE_URL: str = "http://localhost:8001"
    # true: replay nothing (scripts/publish_query.py smoke tests only).
    USE_MOCK_HISTORY: bool = False

    # --- Knowledge service (documents: @-mentions, conversation uploads) ---
    KNOWLEDGE_SERVICE_URL: str = ""

    # --- Agent configuration microservice ---
    # Runtime loads the stored AgentConfig (+ enabled skills) from here.
    AGENT_SERVICE_URL: str = "http://localhost:8002"
    # When true, skip agent-service and run every agent with the static
    # MODEL/SYSTEM_PROMPT (its model, prompt and skills ignored) — a test toggle.
    # MODEL/SYSTEM_PROMPT are always the fallback when AgentInput has no agent_id.
    USE_MOCK_AGENT_CONFIG: bool = False

    # --- Identity (service-to-service auth; see libs/platform-auth) ---
    # The worker acts for a run's user when calling other services: every
    # outbound request carries a fresh X-Platform-Identity signed with this
    # shared key. It never sees user JWTs.
    INTERNAL_SIGNING_KEY: str = ""
    SERVICE_NAME: str = "wkr-agent"
    IDENTITY_SERVICE_URL: str = "http://localhost:8003"

    # --- MCP (tools from the agent's connectors, resolved per user via agent-service) ---
    # Cap on MCP tools handed to the model, to protect the prompt budget.
    MCP_MAX_TOOLS_PER_AGENT: int = 128
    MCP_CONNECT_TIMEOUT_SECONDS: float = 8.0
    MCP_SSE_READ_TIMEOUT_SECONDS: float = 30.0
    MCP_TOOLS_FETCH_TIMEOUT_SECONDS: float = 15.0
    # Ceiling on the whole tool-fetch phase, not just one server — without it,
    # N slow servers stack up to N × the per-server timeout before any token.
    MCP_GET_TOOLS_DEADLINE_SECONDS: float = 45.0
    # Cache bounds: entries hold live MCP clients, so the map must not grow
    # forever, and a TTL is what lets an edited MCP config take effect without
    # restarting the worker.
    MCP_CACHE_MAX_ENTRIES: int = 128
    MCP_CACHE_TTL_SECONDS: float = 300.0

    # --- Sandbox (Daytona), one per conversation, resumed across turns ---
    # When true (and DAYTONA_API_KEY set), runs get the conversation's sandbox
    # as their filesystem backend, plus display_media and write-surfacing, so
    # produced files become artifacts. Idle sandboxes are stopped, archived and
    # finally deleted by Daytona itself on the intervals below.
    USE_SANDBOX: bool = False
    DAYTONA_API_KEY: str = ""
    DAYTONA_API_URL: str = ""  # blank → SDK default (Daytona cloud)
    DAYTONA_TARGET: str = ""  # blank → SDK default region
    DAYTONA_ORGANIZATION_ID: str = ""
    # A pre-built snapshot with the toolchain skills expect (matplotlib,
    # WeasyPrint, poppler). Blank → DAYTONA_IMAGE, else Daytona's default.
    DAYTONA_SNAPSHOT: str = ""
    DAYTONA_IMAGE: str = ""
    DAYTONA_AUTO_STOP_MINUTES: int = 20
    DAYTONA_AUTO_ARCHIVE_MINUTES: int = 60
    DAYTONA_AUTO_DELETE_MINUTES: int = 1440
    DAYTONA_CREATE_TIMEOUT_SECONDS: float = 180.0
    DAYTONA_CPU: int | None = None
    DAYTONA_MEMORY_GB: int | None = None
    DAYTONA_DISK_GB: int | None = None
    # Deleted conversations' sandboxes, published by conversation-service.
    # Blank disables the consumer (Daytona's idle deletion remains).
    SANDBOX_CLEANUP_QUEUE: str = "sandbox_cleanup_queue"
    SANDBOX_UPLOADS_DIR: str = "/workspace/uploads/"
    # Absolute path prefixes inside the sandbox.
    ARTIFACT_WORKSPACE_PREFIX: str = "/workspace/"
    ARTIFACT_OUTPUTS_PREFIX: str = "/workspace/outputs/"
    # Max artifact size the worker will surface (bytes). 200 MiB.
    CONVERSATION_UPLOAD_BYTES_LIMIT: int = 209_715_200

    # --- Dev toggles ---
    # Use a canned streaming agent instead of DeepAgents/LiteLLM so the full
    # RabbitMQ -> Redis -> client path can be exercised without a live LLM.
    USE_MOCK_AGENT: bool = False


settings = Settings()
