from enum import Enum
from typing import TYPE_CHECKING, Annotated, Any, Literal, Optional, Sequence, TypeAlias

from pydantic import BaseModel, Field, field_validator


class CitationType(str, Enum):
    DOCUMENT = "document"
    WEB = "web"
    OTHER = "other"


class Citation(BaseModel):
    citation_type: CitationType
    title: str | None = None
    source: str | None = None
    content: str | None = None


class ToolCall(BaseModel):
    id: str
    name: str
    arguments: dict[str, Any]
    # The MCP connector that exposed this tool ("via Linear" in the trace);
    # None for the worker's own tools.
    connector_name: Optional[str] = None
    connector_slug: Optional[str] = None


class MessageRole(str, Enum):
    USER = "user"
    ASSISTANT = "assistant"
    SYSTEM = "system"
    TOOL = "tool"


class UserMessage(BaseModel):
    role: Literal[MessageRole.USER] = MessageRole.USER
    content: str = ""
    mentioned_document_ids: Optional[list[str]] = None


class AssistantMessage(BaseModel):
    role: Literal[MessageRole.ASSISTANT] = MessageRole.ASSISTANT
    content: str = ""
    tool_calls: Optional[Sequence[ToolCall]] = None
    citations: Optional[Sequence[Citation]] = None
    # Set by conversation-service when this turn was stopped mid-generation.
    # `history.prepare_context` turns it into a marker the model can see; it is
    # never persisted from here and never reaches the provider as a field.
    interrupted: bool = False


class SystemMessage(BaseModel):
    role: Literal[MessageRole.SYSTEM] = MessageRole.SYSTEM
    content: str = ""


class ToolMessage(BaseModel):
    role: Literal[MessageRole.TOOL] = MessageRole.TOOL
    content: str = ""
    tool_call_id: str = ""


# Discriminated on `role`, which is load-bearing rather than cosmetic. As a bare
# union with an unconstrained `MessageRole` field, every member validated every
# payload, so pydantic's smart union resolved a plain `{"role": "assistant",
# "content": ...}` to the *first* member that fit — `UserMessage` — and
# `to_langchain_messages` (which dispatches on isinstance) replayed the agent's
# own replies to the model as HumanMessage. Only rows carrying `tool_calls` or
# `tool_call_id` broke the tie correctly, which is why the tool path looked fine.
Message: TypeAlias = Annotated[
    UserMessage | AssistantMessage | SystemMessage | ToolMessage,
    Field(discriminator="role"),
]


class LLMEventType(str, Enum):
    """Enumeration for LLM event types."""

    START = "START"
    CUSTOM = "CUSTOM"
    DELTA = "DELTA"
    TOOL_CALL = "TOOL_CALL"
    TOOL_RESULT = "TOOL_RESULT"
    COMPLETED = "COMPLETED"
    CITATIONS = "CITATIONS"
    ARTIFACT = "ARTIFACT"
    # Stream-only (never checkpointed): connectors the user must authorize
    # before their tools are available to this agent.
    CONNECTORS_REQUIRED = "CONNECTORS_REQUIRED"
    ERROR = "ERROR"


class ArtifactRef(BaseModel):
    """One sandbox-produced file surfaced into the chat UI.

    `url` is presigned and ephemeral — populated when an LLMEvent is sent
    to the client or when history is hydrated. It is NOT persisted onto
    the conversation message row; that row stores only the durable fields
    (blob_id, name, mime, size, kind) and the URL is re-minted on read.
    """

    blob_id: str
    name: str
    mime: str
    size: int
    kind: Literal["image", "file"]
    url: Optional[str] = None


# ─── Content blocks (chronological assistant-turn layout for the UI) ───
# Mirrors the discriminated union persisted by the conversation service on
# AssistantMessage.metadata["contentBlocks"]. Field names are camelCase to
# match the frontend wire format verbatim.


class TraceStep(BaseModel):
    id: str
    type: Literal["TOOL_CALL", "TOOL_RESULT"]
    status: Literal["pending", "resolved"]
    toolName: str
    arguments: Optional[dict[str, Any]] = None
    resultContent: Optional[str] = None
    timestamp: int
    connectorName: Optional[str] = None
    connectorSlug: Optional[str] = None


class TextContentBlock(BaseModel):
    kind: Literal["text"] = "text"
    id: str
    content: str


class TraceContentBlock(BaseModel):
    kind: Literal["trace"] = "trace"
    id: str
    steps: list[TraceStep]


class ImageContentBlock(BaseModel):
    kind: Literal["image"] = "image"
    id: str
    blobId: str
    alt: str = ""


ContentBlock: TypeAlias = TextContentBlock | TraceContentBlock | ImageContentBlock


class ConnectorPromptRef(BaseModel):
    """A connector the user must authorize (CONNECTORS_REQUIRED payload)."""

    connector_id: str
    name: str
    slug: str
    auth_type: str
    reason: Optional[str] = None
    tool_count: int = 0


class LLMEvent(BaseModel):
    type: LLMEventType
    content: str = ""
    conversation_id: Optional[str] = None
    tool_calls: Optional[list[ToolCall]] = None
    tool_call_id: Optional[str] = None
    tool_name: Optional[str] = None
    # TOOL_RESULT provenance (see ToolCall.connector_*).
    connector_name: Optional[str] = None
    connector_slug: Optional[str] = None
    required_connectors: Optional[list[ConnectorPromptRef]] = None
    citations: Optional[list[Citation]] = None
    artifacts: Optional[list[ArtifactRef]] = None
    # Set on the terminal COMPLETED / INTERRUPTED event: the assembled
    # chronological blocks (text / trace / image) the conversation service
    # persists on the assistant message. Populated by the worker-side assembler.
    content_blocks: Optional[list[ContentBlock]] = None
    # Why a run stopped early: "cancelled" (the user pressed stop), "timeout"
    # (RUN_TIME_LIMIT_SECONDS) or "shutdown" (worker drain). A client going away
    # is not a reason: runs carry on in the background.
    # Set only on a terminal COMPLETED that was cut short; None otherwise.
    #
    # An interrupted run deliberately reuses `type: COMPLETED` rather than
    # introducing its own event type. `LLMEventType` is a strict enum on the
    # checkpoint consumer, so a value it does not know fails validation, gets
    # dead-lettered, and leaves the run unsettled — which would make this
    # feature's rollout order-dependent (worker last, always). Pydantic ignores
    # unknown *fields* by default, so a COMPLETED event carrying an extra
    # `stop_reason` parses on every version: an old consumer persists the
    # partial as an ordinary turn, a new one additionally tags it. Degrades,
    # never breaks.
    stop_reason: Optional[str] = None

    @property
    def is_interrupted(self) -> bool:
        """Was this turn cut short? Branch on this, never on `stop_reason ==` —
        the property keeps the check as explicit and greppable as a dedicated
        event type would have been, without the wire-format break."""
        return self.stop_reason is not None

    @field_validator("tool_calls")
    def validate_tool_calls(cls, v: list[ToolCall] | None) -> list[ToolCall]:
        if v is None:
            return []
        if not isinstance(v, list):
            raise ValueError(
                "tool_calls must be a list of ToolCall objects if provided"
            )
        for item in v:
            if not isinstance(item, ToolCall):
                raise ValueError("each item in tool_calls must be a ToolCall object")
        return v


class DocumentMention(BaseModel):
    """A document the user @-mentioned this turn (resolved client-side).

    Mirrors chat_service.types.DocumentMentionRequest. Carried on the queue so
    the worker can inject the document's content; resolution lands with the
    knowledge service.
    """

    document_id: str
    document_name: str
    mention_type: Literal["summary", "page", "page_range"]
    page_number: Optional[int] = None
    start_page: Optional[int] = None
    end_page: Optional[int] = None


class PageContext(BaseModel):
    """The app screen the user is looking at — an ephemeral hint, never
    persisted. Mirrors chat_service.types.PageContextRequest."""

    pathname: str
    type: str
    title: str
    summary: str
    data: Optional[dict[str, Any]] = None


class RunContext(BaseModel):
    """Per-run identity and per-turn hints threaded into the agent.

    `user_id` owns artifacts and resolves credentials, `agent_id` loads the
    stored AgentConfig. `mentioned_documents` and `page_context` exist only for
    this turn's model input.
    """

    run_id: str = ""
    conversation_id: str = ""
    user_id: str = ""
    agent_id: Optional[str] = None
    mentioned_documents: list[DocumentMention] = Field(default_factory=list)
    page_context: Optional[PageContext] = None


# ─── Agent configuration (fetched from agent-service at runtime) ───────
# Mirrors the agent-service domain models (agent_service/types.py). Kept in
# sync manually — this is the wire shape of GET /agents/{id}.



class AgentConfig(BaseModel):
    id: str
    user_id: str
    name: str
    description: Optional[str] = None
    system_prompt: Optional[str] = None
    temperature: Optional[float] = None
    max_tokens: Optional[int] = None
    reasoning_effort: Optional[str] = None
    model_name: str
    enabled_builtin_tools: Optional[list[str]] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class ModelSpec(BaseModel):
    """One catalog entry (agent-service GET /models) — what the model accepts.

    Unknown fields are ignored; every capability defaults to "assume yes",
    except reasoning effort, which a model must declare.
    """

    id: str
    provider: Optional[str] = None
    supports_tool_use: bool = True
    supports_temperature: bool = True
    supports_vision: bool = False
    supports_reasoning_effort: bool = False
    reasoning_effort_levels: list[str] = Field(default_factory=list)
    default_reasoning_effort: Optional[str] = None
    max_output_tokens: Optional[int] = None


class CheckpointEnvelope(BaseModel):
    """Payload published to the checkpoint queue for the conversation service.

    Carries the identifying context alongside the LLMEvent so the consumer can
    persist the event against the right run/conversation as a checkpoint.

    `seq` is a monotonic per-run counter stamped by the worker: it orders the
    durable log and makes the consumer's inserts idempotent on (run_id, seq).
    """

    run_id: str
    conversation_id: str
    user_id: str
    seq: int = 0
    event: LLMEvent


def to_langchain_messages(context: list[Message]) -> list["BaseMessage"]:
    """Convert the domain message model into LangChain messages for inference.

    Imported lazily so that modules which only need the domain types (e.g. the
    publisher/consumer envelopes) don't pull in LangChain.

    `AssistantMessage.tool_calls` MUST be carried onto the `AIMessage`. Providers
    reject a tool result whose id was never declared by the preceding assistant
    message, so dropping them here orphans every replayed ToolMessage and breaks
    the second turn of any tool-using conversation. See `history.prepare_context`
    for the complementary guarantee that a windowed history keeps those pairs
    intact.
    """
    from langchain_core.messages import (
        AIMessage,
        BaseMessage,
        HumanMessage,
    )
    from langchain_core.messages import SystemMessage as LCSystemMessage
    from langchain_core.messages import ToolMessage as LCToolMessage

    lc_messages: list[BaseMessage] = []
    for message in context:
        if isinstance(message, UserMessage):
            lc_messages.append(HumanMessage(content=message.content))
        elif isinstance(message, AssistantMessage):
            lc_tool_calls = [
                {
                    "name": tc.name,
                    "args": tc.arguments or {},
                    "id": tc.id,
                    "type": "tool_call",
                }
                for tc in (message.tool_calls or [])
            ]
            lc_messages.append(
                AIMessage(content=message.content, tool_calls=lc_tool_calls)
            )
        elif isinstance(message, SystemMessage):
            lc_messages.append(LCSystemMessage(content=message.content))
        elif isinstance(message, ToolMessage):
            lc_messages.append(
                LCToolMessage(
                    content=message.content,
                    tool_call_id=message.tool_call_id,
                )
            )
    return lc_messages


if TYPE_CHECKING:
    from langchain_core.messages import BaseMessage


# ─── MCP toolset (agent-service GET /internal/agents/{id}/toolset) ──────


class ToolsetConnection(BaseModel):
    """How to reach one connector for this run. No secret travels here:
    `auth` says how to authenticate each request ("none" | "builtin" |
    "header" | "oauth2"); header/oauth2 credentials are fetched per request."""

    connector_id: str
    slug: str
    name: str
    url: str
    transport: Literal["streamable_http", "sse"] = "streamable_http"
    auth: str = "none"
    enabled_tools: Optional[list[str]] = None


class Toolset(BaseModel):
    config_version: str = ""
    connections: list[ToolsetConnection] = []
    missing: list[ConnectorPromptRef] = []
