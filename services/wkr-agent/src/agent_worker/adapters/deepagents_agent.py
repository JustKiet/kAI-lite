"""AgentPort backed by LangChain DeepAgents.

Runs one turn from its `TurnPlan` (services/turn_planner.py), which has
already settled the agent, model, sandbox, skills, prompt and injected
context. Here the plan becomes an agent: the built-in and connector tools,
the write-surfacing middleware (so files written under the outputs folder
become ARTIFACT events; with a sandbox `display_media` too), and the injected
context placed just
before the user's message. A model without tool support runs as a plain chat
loop instead (no deepagents, whose built-in tools it could not bind).

Streaming uses ``astream(stream_mode=["messages","updates","custom"])``:
  * "messages" → token DELTAs
  * "updates"  → TOOL_CALL / TOOL_RESULT / ARTIFACT (from committed messages,
                 so middleware-attached artifacts are captured)
  * "custom"   → passthrough LLMEvents
"""

from __future__ import annotations

import json
import logging
from typing import Any, AsyncGenerator

from agent_worker.adapters.model_errors import user_facing
from agent_worker.artifacts import ArtifactUploader
from agent_worker.config import settings as st
from agent_worker.context.injection import insert_before_last_user, to_messages
from agent_worker.mcp_cache import MCPClientCache
from agent_worker.middlewares.image_tool import ImageToolMiddleware
from agent_worker.middlewares.tool_exception import AgentToolExceptionMiddleware
from agent_worker.middlewares.write_surfacing import WriteAutoSurfaceMiddleware
from agent_worker.model import build_chat_model
from agent_worker.ports.agent import AgentPort
from agent_worker.tools.common_utils import COMMON_TOOLS
from agent_worker.tools.display_media import build_display_media_tool
from agent_worker.turn_plan import TurnPlan
from agent_worker.types import (
    ArtifactRef,
    AssistantMessage,
    Citation,
    CitationType,
    LLMEvent,
    LLMEventType,
    ToolCall,
    ToolsetConnection,
    UserMessage,
    to_langchain_messages,
)
from agent_worker.user_context import UserContext

logger = logging.getLogger(__name__)

def _content_to_text(content: Any) -> str:
    """Flatten LangChain message content (str or list of blocks) to text."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("type") == "text":
                parts.append(str(block.get("text", "")))
        return "".join(parts)
    return str(content) if content is not None else ""


# Web-search tools whose results carry `sources` → WEB citations. Matched on
# the *bare* name: connector tools arrive prefixed with their slug, so the EXA
# built-in's `exa_web_search` reaches the model as `exa_exa_web_search`.
_WEB_SEARCH_TOOLS = frozenset({"web_search_tool", "web_search", "exa_web_search"})
# The built-in documents connector's semantic search → DOCUMENT citations.
_DOCUMENT_SEARCH_TOOLS = frozenset({"retrieve_relevant_documents"})
_CITATION_SNIPPET_CHARS = 300


def strip_connector_prefix(tool_name: str | None, connector_slug: str | None) -> str:
    """A tool's name without its connector namespace (agensus utils.py)."""
    if not tool_name:
        return ""
    prefix = f"{connector_slug}_" if connector_slug else None
    return tool_name[len(prefix):] if prefix and tool_name.startswith(prefix) else tool_name


def extract_web_citations(text: str) -> list[Citation]:
    """Sources from a web-search tool's JSON result (agensus utils.py)."""
    try:
        sources = json.loads(text).get("sources") or []
    except (json.JSONDecodeError, AttributeError, TypeError):
        return []
    return [
        Citation(
            citation_type=CitationType.WEB,
            title=s.get("title") or None,
            source=s.get("url") or None,
            content=s.get("content") or None,
        )
        for s in sources
        if isinstance(s, dict)
    ]


def extract_document_citations(text: str) -> list[Citation]:
    """Passages from a documents search result, one citation per document."""
    try:
        hits = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return []
    if isinstance(hits, dict):  # structured-content wrapper
        hits = hits.get("result") or []
    seen: dict[str, Citation] = {}
    for hit in hits if isinstance(hits, list) else []:
        if not isinstance(hit, dict) or not hit.get("document_id") or hit["document_id"] in seen:
            continue
        seen[hit["document_id"]] = Citation(
            citation_type=CitationType.DOCUMENT,
            title=hit.get("document_title") or None,
            source=hit["document_id"],
            content=(hit.get("text") or "")[:_CITATION_SNIPPET_CHARS] or None,
        )
    return list(seen.values())


def handle_update_message(
    message: Any, owners: dict[str, ToolsetConnection] | None = None
) -> list[LLMEvent]:
    """Map a committed LangChain message into LLMEvent(s).

    AIMessage with tool_calls → TOOL_CALL. ToolMessage → TOOL_RESULT, preceded
    by CITATIONS for a web-search result, and followed by ARTIFACT when the
    tool stashed refs on additional_kwargs["artifacts"] (display_media and the
    write-surfacing middleware both do this). `owners` attributes each MCP tool
    to the connector that exposed it.
    """
    from langchain_core.messages import AIMessage
    from langchain_core.messages import ToolMessage as LCToolMessage

    owners = owners or {}
    events: list[LLMEvent] = []

    if isinstance(message, AIMessage) and message.tool_calls:
        tool_calls = []
        for tc in message.tool_calls:
            owner = owners.get(tc["name"])
            tool_calls.append(
                ToolCall(
                    id=tc["id"],
                    name=tc["name"],
                    arguments=tc.get("args") or {},
                    connector_name=owner.name if owner else None,
                    connector_slug=owner.slug if owner else None,
                )
            )
        events.append(LLMEvent(type=LLMEventType.TOOL_CALL, tool_calls=tool_calls))

    if isinstance(message, LCToolMessage):
        owner = owners.get(message.name) if message.name else None
        text = _content_to_text(message.content)
        bare = strip_connector_prefix(message.name, owner.slug if owner else None)
        if bare in _WEB_SEARCH_TOOLS:
            citations = extract_web_citations(text)
        elif bare in _DOCUMENT_SEARCH_TOOLS:
            citations = extract_document_citations(text)
        else:
            citations = []
        if citations:
            events.append(LLMEvent(type=LLMEventType.CITATIONS, citations=citations))
        events.append(
            LLMEvent(
                type=LLMEventType.TOOL_RESULT,
                content=text,
                tool_call_id=message.tool_call_id,
                tool_name=message.name,
                connector_name=owner.name if owner else None,
                connector_slug=owner.slug if owner else None,
            )
        )
        artifact_dicts = (message.additional_kwargs or {}).get("artifacts") or []
        if artifact_dicts:
            refs = [ArtifactRef(**a) for a in artifact_dicts]
            events.append(
                LLMEvent(
                    type=LLMEventType.ARTIFACT,
                    tool_call_id=message.tool_call_id,
                    tool_name=message.name,
                    artifacts=refs,
                )
            )

    return events


class DeepAgentsAgent(AgentPort):
    """Builds a DeepAgents agent from a `TurnPlan`, runs it, translates its stream.

    Everything about the turn was settled by the planner; the only thing
    resolved here is the connector tools themselves, which are LangChain
    objects held in a per-user cache. A connector whose tools fail to load
    costs only those tools; any other failure raises, as a `UserFacingError`
    when the user can act on it (adapters/model_errors.py).
    """

    def __init__(self) -> None:
        self._uploader = ArtifactUploader()
        self._mcp_cache = MCPClientCache()

    async def run_turn(self, plan: TurnPlan) -> AsyncGenerator[LLMEvent, None]:
        # A failure raises: the worker is the one place that turns it into the
        # run's terminal ERROR. A provider failure the user can act on (a busy
        # model, a conversation too long) is raised as a UserFacingError, so
        # the worker shows its own message instead of the fixed one.
        try:
            model = build_chat_model(plan.config, plan.spec)
            turn = self._agent_loop(model, plan) if plan.tools_enabled else self._plain_chat(model, plan)
            async for event in turn:
                yield event
        except Exception as exc:
            if (failure := user_facing(exc)) is None:
                raise
            raise failure from exc

    async def _plain_chat(self, model: Any, plan: TurnPlan) -> AsyncGenerator[LLMEvent, None]:
        """A model that cannot call tools gets text only.

        Earlier tool exchanges are dropped from the replay (the provider would
        reject them) and this turn's injected context is folded into the
        system prompt instead of a synthetic tool call.
        """
        from langchain_core.messages import AIMessage, SystemMessage as LCSystemMessage

        system_prompt = plan.system_prompt
        if plan.injected:
            system_prompt += "\n\n## Context for this turn\n" + "\n\n".join(i.content for i in plan.injected)
        replay = [
            m.model_copy(update={"tool_calls": None}) if isinstance(m, AssistantMessage) else m
            for m in plan.context
            if isinstance(m, UserMessage) or (isinstance(m, AssistantMessage) and m.content)
        ]
        final: list[str] = []
        async for chunk in model.astream([LCSystemMessage(content=system_prompt), *to_langchain_messages(replay)]):
            # Chunks when the provider streams; one whole message when it can't.
            if isinstance(chunk, AIMessage):
                text = _content_to_text(chunk.content)
                if text:
                    final.append(text)
                    yield LLMEvent(type=LLMEventType.DELTA, content=text)
        yield LLMEvent(type=LLMEventType.COMPLETED, content="".join(final))

    async def _agent_loop(self, model: Any, plan: TurnPlan) -> AsyncGenerator[LLMEvent, None]:
        from deepagents import create_deep_agent
        from deepagents.backends.state import StateBackend
        from langchain_core.messages import AIMessage

        run = plan.run
        tools: list[Any] = list(COMMON_TOOLS)
        owners: dict[str, ToolsetConnection] = {}
        if plan.toolset is not None:
            try:
                resolved = await self._mcp_cache.get_tools(plan.config.id, run.user_id, plan.toolset)
                tools.extend(resolved.tools)
                owners = resolved.owners
            except Exception:  # noqa: BLE001 — degrade to no MCP tools
                logger.exception("MCP tool load failed for agent %s", plan.config.id)

        # First listed is outermost. The exception net is innermost, so a
        # failing tool becomes an error result that the surfacing middleware
        # ignores (it only surfaces successful writes) and the image rewrite
        # passes through untouched.
        middleware: list[Any] = [ImageToolMiddleware()]
        # Without a sandbox, files live in the run's own state (DeepAgents'
        # StateBackend): `write_file` still works, nothing can be executed,
        # and what is written under the outputs folder is surfaced the same
        # way, so a turn can hand the user a report or a page.
        backend = plan.sandbox if plan.sandbox is not None else StateBackend()
        # Shared sha256 → ref cache, so a file both written and passed to
        # display_media is uploaded once.
        cache: dict[str, dict[str, Any]] = {}
        if plan.sandbox is not None:
            tools.append(
                build_display_media_tool(
                    backend=backend,
                    uploader=self._uploader,
                    user_id=run.user_id,
                    max_bytes=st.CONVERSATION_UPLOAD_BYTES_LIMIT,
                    workspace_prefix=st.ARTIFACT_WORKSPACE_PREFIX,
                    content_cache=cache,
                )
            )
        middleware.append(
            WriteAutoSurfaceMiddleware(
                backend=backend,
                uploader=self._uploader,
                user_id=run.user_id,
                max_bytes=st.CONVERSATION_UPLOAD_BYTES_LIMIT,
                workspace_prefix=st.ARTIFACT_WORKSPACE_PREFIX,
                outputs_prefix=st.ARTIFACT_OUTPUTS_PREFIX,
                content_cache=cache,
            )
        )
        middleware.append(AgentToolExceptionMiddleware())

        kwargs: dict[str, Any] = {
            "model": model,
            "tools": tools,
            "system_prompt": plan.system_prompt,
            "middleware": middleware,
            # Tools read the user's consented facts (time zone, location).
            "context_schema": UserContext,
            "backend": backend,
        }
        if plan.skills_dir:
            kwargs["skills"] = [plan.skills_dir]
        agent = create_deep_agent(**kwargs)

        context = insert_before_last_user(list(plan.context), to_messages(list(plan.injected)))
        final_text: list[str] = []
        async for mode, data in agent.astream(
            {"messages": to_langchain_messages(context)},
            stream_mode=["messages", "updates", "custom"],
            context=plan.user_context,
        ):
            if mode == "messages":
                token, _meta = data
                if isinstance(token, AIMessage):
                    text = _content_to_text(token.content)
                    if text:
                        final_text.append(text)
                        yield LLMEvent(type=LLMEventType.DELTA, content=text)
            elif mode == "updates":
                for _source, update in (data or {}).items():
                    if not isinstance(update, dict):
                        continue
                    for message in update.get("messages", []) or []:
                        for event in handle_update_message(message, owners):
                            yield event
            elif mode == "custom":
                if isinstance(data, LLMEvent):
                    yield data

        yield LLMEvent(type=LLMEventType.COMPLETED, content="".join(final_text))
