"""Destroy the sandboxes of deleted conversations.

conversation-service publishes `{conversation_id, sandbox_id, user_id}` to
`SANDBOX_CLEANUP_QUEUE` when a conversation is deleted; it holds no sandbox
credentials, this worker does. The provider refuses to delete a sandbox not
labelled for that conversation, so a malformed or replayed message cannot
destroy someone else's box. A failed delete is dead-lettered once; the
sandbox runtime's own idle deletion is the backstop.
"""

from __future__ import annotations

import asyncio
import json
import logging

from kai_queue import Broker, Delivery

from agent_worker.ports.sandbox import SandboxProvider

logger = logging.getLogger(__name__)


class SandboxCleanupConsumer:
    def __init__(self, provider: SandboxProvider, queue_name: str) -> None:
        self._provider = provider
        self._queue_name = queue_name

    async def run(self, broker: Broker, tasks: set[asyncio.Task[None]]) -> None:
        await broker.consume(self._queue_name, 1, self.handle, tasks)

    async def handle(self, message: Delivery) -> None:
        try:
            body = json.loads(message.body)
            sandbox_id = str(body["sandbox_id"])
            conversation_id = str(body["conversation_id"])
        except (ValueError, KeyError, TypeError):
            logger.warning("Dropping malformed sandbox-cleanup message")
            await message.reject("unreadable_sandbox_cleanup")
            return
        try:
            await self._provider.kill_sandbox(sandbox_id, conversation_id=conversation_id)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            logger.exception("Sandbox cleanup failed for %s", sandbox_id)
            await message.reject("sandbox_cleanup_failed")
            return
        await message.ack()
