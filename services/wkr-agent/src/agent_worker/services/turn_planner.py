"""Settle everything a turn needs before its first model call.

From the run's ids this works out the agent and its model, whether the model
can use tools, the conversation's sandbox and what goes into it (skills,
uploads), the system prompt, this turn's injected context, the user's
connectors and shared details, and returns them as one `TurnPlan`. The agent
adapter then only builds and runs an agent from the plan.

Failures that only cost a capability degrade here: a sandbox that won't open
means a turn without one, an upload or skill sync that fails means a turn
without those files, an injection that fails is left out. A run
whose agent the user cannot use raises `UserFacingError`; anything else that
stops planning raises as is. The worker ends the turn in ERROR either way.
"""

from __future__ import annotations

import logging
from typing import Any

from agent_worker.adapters.http_client import get_client
from agent_worker.context.documents import resolve_document_mentions
from agent_worker.context.injection import (
    InjectedContext,
    last_user_text,
    page_context_item,
    parse_skill_mentions,
    resolve_skill_mentions,
)
from agent_worker.errors import UserFacingError
from agent_worker.model import supports_tools
from agent_worker.ports.agent_config import AgentConfigPort, AgentUnavailableError
from agent_worker.ports.conversation_sandbox import ConversationSandboxPort
from agent_worker.ports.knowledge import KnowledgeDocument, KnowledgePort
from agent_worker.ports.model_catalog import ModelCatalogPort
from agent_worker.ports.sandbox import SandboxProvider
from agent_worker.ports.toolset import ToolsetPort
from agent_worker.ports.user_context import UserContextPort
from agent_worker.prompting import build_system_prompt
from agent_worker.sandbox.conversation_files import ConversationFilesLoader
from agent_worker.sandbox.lazy import LazySandbox
from agent_worker.skills_loader import SkillSandboxLoader
from agent_worker.turn_plan import DEFAULT_AGENT_ID, TurnPlan, default_config
from agent_worker.types import AgentConfig, Message, RunContext

logger = logging.getLogger(__name__)


class TurnPlanner:
    def __init__(
        self,
        config_port: AgentConfigPort,
        user_context_port: UserContextPort,
        toolset_port: ToolsetPort,
        model_catalog: ModelCatalogPort | None = None,
        sandbox_provider: SandboxProvider | None = None,
        conversation_sandbox: ConversationSandboxPort | None = None,
        knowledge: KnowledgePort | None = None,
    ) -> None:
        self._config_port = config_port
        self._user_context_port = user_context_port
        self._toolset_port = toolset_port
        self._catalog = model_catalog
        self._sandbox_provider = sandbox_provider
        self._conversation_sandbox = conversation_sandbox
        self._knowledge = knowledge
        self._skills_loader = SkillSandboxLoader()
        self._files_loader = ConversationFilesLoader(knowledge) if knowledge is not None else None

    async def plan(self, context: list[Message], run: RunContext) -> TurnPlan:
        cfg = await self._resolve_config(run)
        spec = await self._catalog.get(cfg.model_name, run.user_id) if self._catalog else None
        tools_enabled = supports_tools(spec)

        bundle: list[dict[str, Any]] = []
        if run.agent_id:
            bundle = await self._config_port.fetch_skill_bundle(run.agent_id, run.user_id)

        # Without tools nothing could use a sandbox.
        uploads = await self._conversation_uploads(run) if tools_enabled else []
        sandbox = self._sandbox_for(run, bundle, uploads) if tools_enabled else None
        uploaded_files: list[str] = []
        skills_dir: str | None = None
        if sandbox is not None and (bundle or uploads):
            # deepagents lists /skills before the first model call, and the
            # prompt names the uploaded files, so both need the sandbox now.
            try:
                real = await sandbox.resolve()
            except Exception:  # noqa: BLE001
                logger.exception(
                    "Could not open a sandbox for conversation %s; running without one",
                    run.conversation_id,
                )
                sandbox = None
            else:
                uploaded_files = await self._sync_uploads(uploads, run, real)
        if sandbox is not None and bundle:
            skills_dir = await self._load_skills(cfg, bundle, sandbox)

        system_prompt = build_system_prompt(
            cfg.system_prompt, has_sandbox=sandbox is not None, uploaded_files=uploaded_files
        )
        injected = await self._injected_context(context, run, bundle, sandbox is not None)

        toolset = None
        user_context = None
        if tools_enabled:
            # Resolved for THIS user: on a shared agent each member's calls use
            # their own credentials. A run naming no agent gets the default
            # agent's connectors, which agent management decides (web search).
            toolset = await self._toolset_port.fetch(run.agent_id or DEFAULT_AGENT_ID, run.user_id)
            # Tools read the user's consented facts (time zone, location).
            user_context = await self._user_context_port.fetch(run.user_id)

        return TurnPlan(
            run=run,
            context=tuple(context),
            config=cfg,
            spec=spec,
            tools_enabled=tools_enabled,
            system_prompt=system_prompt,
            injected=tuple(injected),
            toolset=toolset,
            sandbox=sandbox,
            skills_dir=skills_dir,
            user_context=user_context,
        )

    async def _resolve_config(self, run: RunContext) -> AgentConfig:
        """Load the run's AgentConfig as its user; static config only without one.

        agent-service applies the user's visibility rules. A 403/404 used to be
        swallowed here and the run continued on the static default agent —
        answering with a model and prompt the user never chose.
        """
        if run.agent_id:
            try:
                return await self._config_port.fetch(run.agent_id, run.user_id)
            except AgentUnavailableError:
                raise UserFacingError("This agent is not available to you.") from None
        return default_config(run)

    def _sandbox_for(
        self, run: RunContext, bundle: list[dict[str, Any]], uploads: list[KnowledgeDocument]
    ) -> LazySandbox | None:
        """This conversation's sandbox, as a backend that materializes on first use.

        The binding lives on the conversation (service-only), so a later turn
        resumes the same box with `/workspace` and `/skills` intact; Daytona's
        auto-stop/auto-delete reclaim idle ones. A turn that never touches a
        file never starts one.
        """
        provider = self._sandbox_provider
        if provider is None or provider.name == "disabled" or not run.conversation_id:
            return None

        async def resolve() -> Any:
            existing = None
            if self._conversation_sandbox is not None:
                existing = await self._conversation_sandbox.get(run.conversation_id, run.user_id)
            sandbox, sandbox_id = await provider.get_or_create_for_conversation(
                run.conversation_id, existing, run.user_id
            )
            backend = provider.create_backend(sandbox, sandbox_id)
            # Persist whenever it changed — a replacement for a vanished box
            # too, or every later turn would retry the dead id.
            if sandbox_id != existing and self._conversation_sandbox is not None:
                await self._conversation_sandbox.set(run.conversation_id, run.user_id, sandbox_id)
            return backend

        async def prune(backend: Any) -> None:
            # With nothing to load this only removes skills disabled, and
            # uploads deleted, since the sandbox last ran; loading is done
            # eagerly in plan() when there is something to load.
            try:
                if not bundle:
                    await self._skills_loader.load_bundle([], backend)
                if not uploads and self._files_loader is not None:
                    await self._files_loader.sync([], run.user_id, backend)
            except Exception:  # noqa: BLE001
                logger.warning("Could not prune the sandbox", exc_info=True)

        return LazySandbox(resolve, on_resolved=prune)

    async def _load_skills(
        self, cfg: AgentConfig, bundle: list[dict[str, Any]], sandbox: LazySandbox
    ) -> str | None:
        """Sync the agent's skills into the sandbox; where they are, or None."""
        try:
            # Also prunes skills disabled since this sandbox last ran.
            if await self._skills_loader.load_bundle(bundle, await sandbox.resolve()):
                return f"{self._skills_loader.SANDBOX_ROOT}/"
        except Exception:  # noqa: BLE001
            logger.exception("Skill loading failed for agent %s", cfg.id)
        return None

    async def _sync_uploads(self, uploads: list[KnowledgeDocument], run: RunContext, backend: Any) -> list[str]:
        """Copy the uploads into the sandbox; the filenames there, or none.

        Like a skill sync, a failure costs only what it was copying: the turn
        keeps its sandbox, and the prompt names no uploads it may not hold.
        """
        if not uploads or self._files_loader is None:
            return []
        try:
            return await self._files_loader.sync(uploads, run.user_id, backend)
        except Exception:  # noqa: BLE001
            logger.exception(
                "Could not copy the uploads into the sandbox for conversation %s; running without them",
                run.conversation_id,
            )
            return []

    async def _conversation_uploads(self, run: RunContext) -> list[KnowledgeDocument]:
        if self._knowledge is None or not run.conversation_id:
            return []
        try:
            return await self._knowledge.conversation_documents(run.conversation_id, run.user_id)
        except Exception:  # noqa: BLE001
            logger.warning("Could not list the conversation's uploads", exc_info=True)
            return []

    async def _injected_context(
        self,
        context: list[Message],
        run: RunContext,
        bundle: list[dict[str, Any]],
        has_sandbox: bool,
    ) -> list[InjectedContext]:
        items: list[InjectedContext] = []
        text = last_user_text(context)
        if self._knowledge is not None and (run.mentioned_documents or "@" in text):
            try:
                items += await resolve_document_mentions(
                    self._knowledge, run.user_id, run.mentioned_documents, text
                )
            except Exception:  # noqa: BLE001
                logger.exception("Document mention injection failed; continuing without it")
        if run.page_context is not None:
            items.append(page_context_item(run.page_context))
        if run.agent_id:
            names = parse_skill_mentions(text)
            if names:
                try:
                    items += await resolve_skill_mentions(
                        names,
                        bundle,
                        http=get_client("skills", timeout=30.0),
                        has_sandbox=has_sandbox,
                    )
                except Exception:  # noqa: BLE001
                    logger.exception("Skill mention injection failed; continuing without it")
        return items
