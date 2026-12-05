import asyncio
import logging
import time

import httpx
from pydantic import TypeAdapter

from agent_worker.adapters.http_client import get_client
from agent_worker.config import settings as st
from agent_worker.identity import acting_for
from agent_worker.ports.history import ConversationHistoryPort
from agent_worker.types import Message

logger = logging.getLogger(__name__)

_MESSAGES_ADAPTER = TypeAdapter(list[Message])


class HttpConversationHistory(ConversationHistoryPort):
    """Fetches conversation history from the conversation microservice over HTTP."""

    def __init__(self, base_url: str | None = None, timeout: float = 5.0) -> None:
        self._base_url = (base_url or st.CONVERSATION_SERVICE_URL).rstrip("/")
        self._timeout = timeout

    async def fetch(
        self, conversation_id: str, user_id: str, limit: int | None = None
    ) -> list[Message]:
        url = f"{self._base_url}/conversations/{conversation_id}/messages"
        params: dict[str, str | int] = {}
        if limit is not None and limit > 0:
            params["limit"] = limit
        client = get_client("conversation", timeout=self._timeout)
        resp = await client.get(url, params=params, auth=acting_for(user_id))
        resp.raise_for_status()
        return _MESSAGES_ADAPTER.validate_python(resp.json())

    async def wait_for_prior_turns(
        self, conversation_id: str, user_id: str, turn_seq: int, timeout: float
    ) -> bool:
        """Block until every turn before `turn_seq` has written its reply.

        Materialization is asynchronous, so a run that reads history immediately
        can miss the previous answer — the agent then appears to forget the turn
        it just finished. Measured margin without this: ~16ms.

        Returns True once settled, False if `timeout` elapsed. A timeout is not
        fatal: the run proceeds with a possibly incomplete transcript, which is
        strictly better than refusing to answer.
        """
        if turn_seq <= 1 or timeout <= 0:
            return True

        url = f"{self._base_url}/conversations/{conversation_id}/turns/settled"
        client = get_client("conversation", timeout=self._timeout)
        deadline = time.monotonic() + timeout
        delay = 0.02
        while True:
            try:
                resp = await client.get(
                    url, params={"before_turn_seq": turn_seq}, auth=acting_for(user_id)
                )
                resp.raise_for_status()
                body = resp.json()
                if body.get("settled"):
                    return True
                pending = body.get("pending_turns")
            except httpx.HTTPError:
                # Treat an unreachable check as "cannot know" and stop waiting;
                # the history fetch itself will surface a real outage.
                logger.warning(
                    "Could not check turn settlement for %s", conversation_id,
                    exc_info=True,
                )
                return False

            if time.monotonic() >= deadline:
                logger.warning(
                    "Turn %d proceeding with unsettled prior turn(s) %s after %.1fs",
                    turn_seq,
                    pending,
                    timeout,
                )
                return False
            await asyncio.sleep(min(delay, max(0.0, deadline - time.monotonic())))
            delay = min(delay * 2, 0.25)  # 20ms → 250ms
