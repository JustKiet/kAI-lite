from agent_worker.ports.history import ConversationHistoryPort
from agent_worker.types import Message


class MockConversationHistory(ConversationHistoryPort):
    """No-op history adapter for local e2e runs before the service exists."""

    async def fetch(
        self, conversation_id: str, user_id: str, limit: int | None = None
    ) -> list[Message]:
        return []
