from abc import ABC, abstractmethod


class ScopeAccessPort(ABC):
    """Does the caller own this project / conversation? (conversation-service)"""

    @abstractmethod
    async def can_use(self, scope_type: str, scope_id: str, user_id: str) -> bool: ...
