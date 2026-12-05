"""Publishes LLM events to a per-run Redis Stream.

Replaces Pub/Sub, which is fire-and-forget: any event produced before the reader
attaches is gone. That was survivable only because chat-service controlled both
sides and could subscribe before publishing. A stream removes the ordering
requirement entirely — a reader starting from id `0` sees everything, however
late it attaches — which also makes a dropped client able to resume (F14).

The trade is that a stream is a real key with a lifetime, so it needs bounding
(`MAXLEN`) and expiry, where Pub/Sub needed neither.
"""

import logging

from redis.asyncio import Redis

from agent_worker.config import settings as st
from agent_worker.ports.events import EventPublisherPort
from agent_worker.types import LLMEvent

logger = logging.getLogger(__name__)


class RedisStreamEventPublisher(EventPublisherPort):
    def __init__(self, redis_url: str | None = None) -> None:
        self._client: Redis = Redis.from_url(
            redis_url or st.REDIS_URL, decode_responses=True
        )

    async def publish(self, channel: str, event: LLMEvent) -> None:
        """Append one event. `channel` is the stream key (`llm:events:{run_id}`).

        `MAXLEN ~` caps a runaway run's memory. The cap must stay comfortably
        above the number of events one run can emit, or a reader that falls behind
        would see entries trimmed from under it.
        """
        await self._client.xadd(
            channel,
            {"data": event.model_dump_json()},
            maxlen=st.EVENT_STREAM_MAXLEN,
            approximate=True,
        )

    async def finalize(self, channel: str) -> None:
        """Set the stream's TTL once a run has emitted its terminal event.

        Kept alive briefly afterwards so a client that dropped mid-run can still
        reconnect and replay. Without this, per-run keys accumulate forever.
        """
        try:
            await self._client.expire(channel, st.EVENT_STREAM_TTL_SECONDS)
        except Exception:  # noqa: BLE001 - never fail a run over cleanup
            logger.warning("Could not set TTL on %s", channel, exc_info=True)

    async def close(self) -> None:
        await self._client.aclose()
