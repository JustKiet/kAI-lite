"""What one turn runs with, settled before the first model call.

`TurnPlanner` (services/turn_planner.py) works a plan out from the run's ids:
which agent and model, whether tools are on, the sandbox and what it holds,
the system prompt, this turn's injected context, the user's connectors and
shared details. An `AgentPort` then only builds an agent from the plan, runs
it and translates what it streams. Nothing here is looked up again once the
model is running, so every decision in it can be tested without a model.

Imports stay light: the echo agent's runs use a plan too, and they must not
need deepagents or LangChain installed.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from agent_worker.config import settings as st
from agent_worker.types import AgentConfig, ConnectorPromptRef, Message, ModelSpec, RunContext, Toolset
from agent_worker.user_context import UserContext

if TYPE_CHECKING:
    from agent_worker.context.injection import InjectedContext
    from agent_worker.sandbox.lazy import LazySandbox


DEFAULT_AGENT_ID = "default"
"""The agent a run that names none answers as. Agent management and the gateway
resolve its connectors (web search only) under this id; stored agents have
UUIDs, so none can take it."""


def default_config(run: RunContext) -> AgentConfig:
    """The static agent a run that names none answers with (env settings)."""
    return AgentConfig(
        id=run.agent_id or DEFAULT_AGENT_ID,
        user_id=run.user_id,
        name="default",
        system_prompt=st.SYSTEM_PROMPT,
        model_name=st.MODEL,
    )


@dataclass(frozen=True)
class TurnPlan:
    run: RunContext
    context: tuple[Message, ...]
    """The conversation as the model replays it, without this turn's injections."""
    config: AgentConfig
    spec: ModelSpec | None
    """The model's catalog entry; None when the catalog has none (assumed tool-capable)."""
    tools_enabled: bool
    """False for a model that cannot call tools: it runs as a plain chat."""
    system_prompt: str
    injected: tuple[InjectedContext, ...] = ()
    """This turn's documents, page and /skill context, for the model only."""
    toolset: Toolset | None = None
    """The agent's connectors for this user (the default agent's when the run names none);
    None without tools."""
    sandbox: LazySandbox | None = None
    """The conversation's sandbox; it starts on first use unless skills or uploads opened it."""
    skills_dir: str | None = None
    """Where the agent's skills were synced in the sandbox; None when there are none."""
    user_context: UserContext | None = None
    """What the user consented to share, for tools; fetched only when tools are on."""

    @classmethod
    def unplanned(cls, context: list[Message], run: RunContext) -> TurnPlan:
        """A plan with nothing looked up, for an agent that needs nothing (the echo agent)."""
        return cls(
            run=run,
            context=tuple(context),
            config=default_config(run),
            spec=None,
            tools_enabled=False,
            system_prompt=st.SYSTEM_PROMPT,
        )

    @property
    def missing_connectors(self) -> list[ConnectorPromptRef]:
        """Connectors the agent uses that this user has not connected yet."""
        return list(self.toolset.missing) if self.toolset is not None else []
