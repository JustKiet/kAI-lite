from abc import ABC, abstractmethod
from typing import Any

from agent_worker.types import AgentConfig


class AgentUnavailableError(Exception):
    """The run's user cannot use this agent (403/404 from agent-service)."""


class AgentConfigFetchError(Exception):
    """agent-service could not be reached or answered unexpectedly."""


class AgentConfigPort(ABC):
    """Outbound port for loading a stored AgentConfig (+ enabled skills) at
    inference time from the agent-service (management plane)."""

    @abstractmethod
    async def fetch(self, agent_id: str, user_id: str) -> AgentConfig:
        """The agent as `user_id` may use it.

        Raises `AgentUnavailableError` if the user cannot see it (or it does not
        exist) and `AgentConfigFetchError` if agent-service cannot answer — a
        run with an explicit agent_id must never fall back to a different agent.
        """
        ...

    @abstractmethod
    async def fetch_skill_bundle(self, agent_id: str, user_id: str) -> list[dict[str, Any]]:
        """Enabled-skill files as [{name, updated_at, files:[{rel_path, url}]}].
        Empty list when the agent has no skills or none are resolvable."""
        ...
