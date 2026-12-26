from dependency_injector import containers, providers
from kai_queue import Broker

from agent_worker.adapters.echo_agent import EchoAgent
from agent_worker.adapters.http_agent_config import HttpAgentConfig
from agent_worker.adapters.http_conversation_sandbox import HttpConversationSandbox
from agent_worker.adapters.http_history import HttpConversationHistory
from agent_worker.adapters.http_knowledge import HttpKnowledge
from agent_worker.adapters.http_model_catalog import HttpModelCatalog
from agent_worker.adapters.http_toolset import HttpToolset
from agent_worker.adapters.http_user_context import HttpUserContext
from agent_worker.adapters.mock_agent_config import MockAgentConfig
from agent_worker.adapters.mock_history import MockConversationHistory
from agent_worker.adapters.jetstream_checkpoint import JetStreamCheckpointPublisher
from agent_worker.adapters.redis_cancellation import RedisCancellationListener
from agent_worker.adapters.redis_events import RedisEventPublisher
from agent_worker.adapters.jetstream_sandbox_cleanup import SandboxCleanupConsumer
from agent_worker.adapters.redis_run_claims import RedisRunClaims
from agent_worker.adapters.redis_stream_events import RedisStreamEventPublisher
from agent_worker.config import settings as st
from agent_worker.ports.sandbox import DisabledSandboxProvider, SandboxProvider
from agent_worker.ports.agent_config import AgentConfigPort
from agent_worker.ports.agent import AgentPort
from agent_worker.ports.user_context import UserContextPort
from agent_worker.ports.toolset import ToolsetPort
from agent_worker.ports.model_catalog import ModelCatalogPort
from agent_worker.ports.conversation_sandbox import ConversationSandboxPort
from agent_worker.ports.knowledge import KnowledgePort
from agent_worker.services.agent_service import AgentService
from agent_worker.services.turn_planner import TurnPlanner
from agent_worker.worker import AgentWorker


def _agent_config_provider() -> providers.Provider[AgentConfigPort]:
    if st.USE_MOCK_AGENT_CONFIG:
        return providers.Singleton(MockAgentConfig)
    return providers.Singleton(HttpAgentConfig)


def sandbox_enabled() -> bool:
    return st.USE_SANDBOX and bool(st.DAYTONA_API_KEY)


def _sandbox_provider() -> providers.Provider[SandboxProvider]:
    if not sandbox_enabled():
        return providers.Singleton(DisabledSandboxProvider)
    # Imported lazily: the Daytona SDK is the optional `sandbox` extra.
    from agent_worker.sandbox.daytona_provider import DaytonaProvider

    return providers.Singleton(
        DaytonaProvider,
        api_key=st.DAYTONA_API_KEY,
        api_url=st.DAYTONA_API_URL or None,
        target=st.DAYTONA_TARGET or None,
        organization_id=st.DAYTONA_ORGANIZATION_ID or None,
        snapshot=st.DAYTONA_SNAPSHOT or None,
        image=st.DAYTONA_IMAGE or None,
        auto_stop_minutes=st.DAYTONA_AUTO_STOP_MINUTES,
        auto_archive_minutes=st.DAYTONA_AUTO_ARCHIVE_MINUTES,
        auto_delete_minutes=st.DAYTONA_AUTO_DELETE_MINUTES,
        create_timeout_seconds=st.DAYTONA_CREATE_TIMEOUT_SECONDS,
        cpu=st.DAYTONA_CPU,
        memory_gb=st.DAYTONA_MEMORY_GB,
        disk_gb=st.DAYTONA_DISK_GB,
    )


def _agent_provider() -> providers.Provider[AgentPort]:
    if st.USE_MOCK_AGENT:
        return providers.Singleton(EchoAgent)
    # Imported lazily so a mock run never needs deepagents/langchain-openai.
    from agent_worker.adapters.deepagents_agent import DeepAgentsAgent

    return providers.Singleton(DeepAgentsAgent)


def _planner_provider(
    agent_config: providers.Provider[AgentConfigPort],
    user_context: providers.Provider[UserContextPort],
    toolset: providers.Provider[ToolsetPort],
    model_catalog: providers.Provider[ModelCatalogPort],
    sandbox_provider: providers.Provider[SandboxProvider],
    conversation_sandbox: providers.Provider[ConversationSandboxPort],
    knowledge: providers.Provider[KnowledgePort],
) -> providers.Provider[None | TurnPlanner]:
    if st.USE_MOCK_AGENT:
        # The echo agent needs nothing looked up: a mock run makes no calls.
        return providers.Object(None)

    return providers.Singleton(
        TurnPlanner,
        config_port=agent_config,
        user_context_port=user_context,
        toolset_port=toolset,
        model_catalog=model_catalog,
        sandbox_provider=sandbox_provider,
        conversation_sandbox=conversation_sandbox,
        knowledge=knowledge,
    )


class Container(containers.DeclarativeContainer):
    """Wires the hexagonal graph: adapters -> service -> worker."""

    agent_config = _agent_config_provider()
    # Best-effort: a run without user context just doesn't know the time zone.
    user_context = providers.Singleton(HttpUserContext)
    # The agent's MCP connectors, resolved per user by agent-service.
    toolset = providers.Singleton(HttpToolset)
    model_catalog = providers.Singleton(
        HttpModelCatalog, ttl_seconds=st.MODEL_CATALOG_TTL_SECONDS
    )
    sandbox_provider = _sandbox_provider()
    conversation_sandbox = providers.Singleton(HttpConversationSandbox)
    knowledge = (
        providers.Singleton(HttpKnowledge)
        if st.KNOWLEDGE_SERVICE_URL
        else providers.Object(None)
    )
    planner = _planner_provider(
        agent_config,
        user_context,
        toolset,
        model_catalog,
        sandbox_provider,
        conversation_sandbox,
        knowledge,
    )
    agent = _agent_provider()
    # Only a worker that can reach the sandbox runtime consumes cleanups.
    sandbox_cleanup = (
        providers.Singleton(
            SandboxCleanupConsumer,
            provider=sandbox_provider,
            queue_name=st.SANDBOX_CLEANUP_QUEUE,
        )
        if sandbox_enabled() and st.SANDBOX_CLEANUP_QUEUE
        else providers.Object(None)
    )

    history = providers.Singleton(
        MockConversationHistory if st.USE_MOCK_HISTORY else HttpConversationHistory
    )

    # Streams by default: Pub/Sub drops anything published before the reader
    # attaches, which the outbox-style dispatch in docs/backend/event-fanout-design.md
    # would have made a live bug. Streams also make a dropped run replayable.
    events = providers.Singleton(
        RedisEventPublisher if st.USE_PUBSUB_EVENTS else RedisStreamEventPublisher
    )
    broker = providers.Singleton(
        Broker, st.NATS_URL, st.NATS_USER, st.NATS_PASSWORD, "worker"
    )
    checkpoints = providers.Singleton(JetStreamCheckpointPublisher, broker=broker)
    claims = providers.Singleton(RedisRunClaims)
    cancellations = providers.Singleton(RedisCancellationListener)

    agent_service = providers.Singleton(AgentService, agent=agent, planner=planner)

    worker = providers.Singleton(
        AgentWorker,
        agent_service=agent_service,
        history=history,
        events=events,
        checkpoints=checkpoints,
        cancellations=cancellations,
        sandbox_cleanup=sandbox_cleanup,
        broker=broker,
        claims=claims,
    )
