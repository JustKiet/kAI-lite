"""Guard paid inference and tool execution across duplicate deliveries."""

import math

from redis.asyncio import Redis

from agent_worker.config import settings as st


class RedisRunClaims:
    def __init__(self) -> None:
        self._client = Redis.from_url(st.REDIS_URL, socket_timeout=5, socket_connect_timeout=3)
        self._prefix = st.EVENT_CHANNEL_PREFIX + "dispatch:"
        self._ttl = max(86400, math.ceil(st.RUN_TIME_LIMIT_SECONDS + st.WORKER_DRAIN_SECONDS + 60))

    async def begin(self, run_id: str) -> bytes | None:
        key = self._prefix + run_id
        if await self._client.set(key, "started", nx=True, ex=self._ttl):
            return None
        return await self._client.get(key) or b"started"

    async def finish(self, run_id: str) -> None:
        await self._client.set(self._prefix + run_id, "finished", ex=self._ttl)

    async def close(self) -> None:
        await self._client.aclose()
