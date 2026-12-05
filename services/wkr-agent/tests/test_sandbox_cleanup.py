"""Deleted conversations' sandboxes are destroyed — only their own."""

import json

from agent_worker.adapters.rabbitmq_sandbox_cleanup import SandboxCleanupConsumer
from agent_worker.ports.sandbox import SandboxProvider


class Message:
    def __init__(self, body):
        self.body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.acked = self.nacked = False

    async def ack(self):
        self.acked = True

    async def nack(self, requeue=True):
        assert requeue is False  # never loop on a poison message
        self.nacked = True


class Provider(SandboxProvider):
    def __init__(self, fail=False):
        self.fail, self.killed = fail, []

    @property
    def name(self):
        return "fake"

    async def get_or_create_for_conversation(self, conversation_id, sandbox_id, user_id):
        raise NotImplementedError

    async def kill_sandbox(self, sandbox_id, conversation_id=None):
        if self.fail:
            raise RuntimeError("daytona down")
        self.killed.append((sandbox_id, conversation_id))

    def create_backend(self, sandbox, sandbox_id):
        raise NotImplementedError


async def test_cleanup_passes_the_conversation_so_the_provider_can_check_labels():
    provider, msg = Provider(), Message({"conversation_id": "c-1", "sandbox_id": "sb-1", "user_id": "u"})
    await SandboxCleanupConsumer(provider, "q").handle(msg)
    assert provider.killed == [("sb-1", "c-1")] and msg.acked


async def test_malformed_and_failed_cleanups_are_dead_lettered():
    for provider, msg in [
        (Provider(), Message(b"not json")),
        (Provider(), Message({"sandbox_id": "sb-1"})),
        (Provider(fail=True), Message({"conversation_id": "c", "sandbox_id": "sb"})),
    ]:
        await SandboxCleanupConsumer(provider, "q").handle(msg)
        assert msg.nacked and not msg.acked
