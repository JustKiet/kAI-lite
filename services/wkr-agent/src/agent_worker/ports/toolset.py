from abc import ABC, abstractmethod

from agent_worker.types import Toolset


class ToolsetPort(ABC):
    """Outbound port to agent-service for an agent's MCP connectors, as one user."""

    @abstractmethod
    async def fetch(self, agent_id: str, user_id: str) -> Toolset:
        """Connections for this run plus connectors still needing authorization.
        Never raises: on failure, an empty toolset (the run continues without
        MCP tools, as it always did when a server failed)."""
        ...
