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

from kai_queue import create_broker

from agent_worker.config import settings as st
from agent_worker.types import UserMessage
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

    broker = create_broker(
        st, "chat",
        nats_user=os.getenv("NATS_PUBLISH_USER", st.NATS_USER),
        nats_password=os.getenv("NATS_PUBLISH_PASSWORD", st.NATS_PASSWORD),
    )
    try:
        await broker.publish(st.LLM_QUEUE, payload.model_dump_json().encode(), run_id)
    finally:
        await broker.close()
    print(f"[publisher] sent run_id={run_id!r} -> {st.LLM_QUEUE!r}: {text!r}")


if __name__ == "__main__":
    run_id = sys.argv[1] if len(sys.argv) > 1 else "demo-run"
    text = " ".join(sys.argv[2:]) or "Hello from the test client!"
    asyncio.run(main(run_id, text))
