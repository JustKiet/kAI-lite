from abc import ABC, abstractmethod

from agent_worker.types import Message


class ConversationHistoryPort(ABC):
    """Outbound port for hydrating prior conversation history before inference."""

    @abstractmethod
    async def fetch(
        self, conversation_id: str, user_id: str, limit: int | None = None
    ) -> list[Message]:
        """Return the ordered prior messages for a conversation.

        `limit` caps the result to the most recent N messages (still returned
        oldest-first). Bounding it here keeps the HTTP payload from growing with
        conversation length; the caller additionally windows for context budget.
        """
        ...

    async def wait_for_prior_turns(
        self, conversation_id: str, user_id: str, turn_seq: int, timeout: float
    ) -> bool:
        """Block until every turn before `turn_seq` has settled.

        Default implementation assumes nothing to wait for. Returns True when
        settled, False on timeout — a timeout is not fatal, the run just proceeds
        with a possibly incomplete transcript.
        """
        return True
