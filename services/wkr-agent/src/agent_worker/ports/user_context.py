from abc import ABC, abstractmethod

from agent_worker.user_context import UserContext


class UserContextPort(ABC):
    """Outbound port for the consent-filtered facts a run may know about its user."""

    @abstractmethod
    async def fetch(self, user_id: str) -> UserContext:
        """Never raises: on any failure, return a bare `UserContext(user_id)`,
        so a run degrades to "time zone unknown" rather than failing."""
        ...
