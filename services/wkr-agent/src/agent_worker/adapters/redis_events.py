from redis.asyncio import Redis

from agent_worker.config import settings as st
from agent_worker.ports.events import EventPublisherPort
from agent_worker.types import LLMEvent


class RedisEventPublisher(EventPublisherPort):
    """Publishes LLM events to Redis Pub/Sub channels for streaming clients."""

    def __init__(self, redis_url: str | None = None) -> None:
        self._client: Redis = Redis.from_url(redis_url or st.REDIS_URL)

    async def publish(self, channel: str, event: LLMEvent) -> None:
        await self._client.publish(channel, event.model_dump_json())

    async def close(self) -> None:
        await self._client.aclose()
