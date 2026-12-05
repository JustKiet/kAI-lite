#!/usr/bin/env python
"""Test client: replay a run's Redis stream and echo events until it ends.

Usage:
    uv run python scripts/redis_echo_client.py [run_id]

Use the same run_id when publishing the query.
"""

import asyncio
import sys

from redis.asyncio import Redis

from agent_worker.config import settings as st
from agent_worker.types import LLMEvent, LLMEventType


async def main(run_id: str) -> int:
    channel = f"{st.EVENT_CHANNEL_PREFIX}{run_id}"
    cursor = "0"
    async with Redis.from_url(st.REDIS_URL, decode_responses=True) as client:
        try:
            async with asyncio.timeout(120):
                while True:
                    for _, entries in await client.xread({channel: cursor}, count=100, block=2000):
                        for cursor, fields in entries:
                            event = LLMEvent.model_validate_json(fields["data"])
                            if event.type == LLMEventType.DELTA:
                                print(event.content, end="", flush=True)
                            else:
                                print(f"\n[{event.type.value}] {event.content!r}")

                            if event.type in (LLMEventType.COMPLETED, LLMEventType.ERROR):
                                return int(event.type == LLMEventType.ERROR)
        except TimeoutError:
            print(f"Timed out waiting for a terminal event on {channel!r}", file=sys.stderr)
            return 1


if __name__ == "__main__":
    run_id = sys.argv[1] if len(sys.argv) > 1 else "demo-run"
    raise SystemExit(asyncio.run(main(run_id)))
