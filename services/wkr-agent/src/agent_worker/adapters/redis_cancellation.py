"""Redis Pub/Sub cancellation listener.

One subscription for the whole process (not one per run) — the run id travels in
the payload. Publisher side is `chat_service.services.chat_service`, which signals
whenever a relay ends without a terminal event: client disconnect or timeout.
"""

import json
import logging
from collections.abc import Callable

from redis.asyncio import Redis

from agent_worker.config import settings as st
from agent_worker.ports.cancellation import CancellationListenerPort

logger = logging.getLogger(__name__)


class RedisCancellationListener(CancellationListenerPort):
    def __init__(self, redis_url: str | None = None) -> None:
        self._client: Redis = Redis.from_url(
            redis_url or st.REDIS_URL, decode_responses=True
        )

    async def listen(self, on_cancel: Callable[[str], None]) -> None:
        pubsub = self._client.pubsub()  # type: ignore[no-untyped-call]
        await pubsub.subscribe(st.CANCEL_CHANNEL)
        logger.info("Listening for cancellations on %r.", st.CANCEL_CHANNEL)
        try:
            async for message in pubsub.listen():  # type: ignore[no-untyped-call]
                if message.get("type") != "message":
                    continue
                run_id = self._parse(message.get("data"))
                if run_id:
                    on_cancel(run_id)
        finally:
            try:
                await pubsub.unsubscribe(st.CANCEL_CHANNEL)  # type: ignore[no-untyped-call]
            finally:
                await pubsub.aclose()

    @staticmethod
    def _parse(raw: object) -> str | None:
        if not isinstance(raw, str):
            return None
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            logger.warning("Ignoring malformed cancellation payload")
            return None
        run_id = payload.get("run_id") if isinstance(payload, dict) else None
        return run_id if isinstance(run_id, str) and run_id else None

    async def close(self) -> None:
        await self._client.aclose()
