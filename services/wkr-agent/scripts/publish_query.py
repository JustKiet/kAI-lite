#!/usr/bin/env python
"""Publish a sample inference request to the LLM work queue.

Usage:
    uv run python scripts/publish_query.py [run_id] [query text...]

Set AGENT_ID in the environment to run against a stored AgentConfig
(otherwise the worker falls back to the static MODEL/SYSTEM_PROMPT).
"""

import asyncio
import os
import sys

import aio_pika

from agent_worker.config import settings as st
from agent_worker.types import UserMessage
from agent_worker.utils.queue import connect, ensure_topology
from agent_worker.worker import AgentInput


async def main(run_id: str, text: str) -> None:
    # `seed_messages` is the whole point of this script: it drives a run without
    # conversation-service. Requires USE_MOCK_HISTORY=true, since seeds are only
    # honoured when no persisted history exists. See AgentInput in worker.py.
    payload = AgentInput(
        run_id=run_id,
        conversation_id="conv-1",
        user_id="user-1",
        seed_messages=[UserMessage(content=text)],
        agent_id=os.environ.get("AGENT_ID"),
    )

    connection = await connect()
    await ensure_topology(connection, st.LLM_QUEUE)
    channel = await connection.channel()
    await channel.default_exchange.publish(
        aio_pika.Message(
            body=payload.model_dump_json().encode("utf-8"),
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            content_type="application/json",
        ),
        routing_key=st.LLM_QUEUE,
    )
    print(f"[publisher] sent run_id={run_id!r} -> {st.LLM_QUEUE!r}: {text!r}")
    await connection.close()


if __name__ == "__main__":
    run_id = sys.argv[1] if len(sys.argv) > 1 else "demo-run"
    text = " ".join(sys.argv[2:]) or "Hello from the test client!"
    asyncio.run(main(run_id, text))
