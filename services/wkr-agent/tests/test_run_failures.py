"""A run that fails ends cleanly: one terminal ERROR, live and durable.

Whether the agent reports the failure as an event or raises, and whether it
had already said something, followers see exactly one terminal event, the
checkpoint log records it once with no gap or repeat in its sequence, and the
queue message is acked so it is not redelivered.

The worker is the one place a failure becomes that ERROR, so it also decides
what the user reads: a UserFacingError's own message, else a fixed one. The
exception's text stays in the log.
"""

import pytest

from agent_worker.errors import UserFacingError
from agent_worker.ports.checkpoint import CheckpointDeliveryError
from agent_worker.services.agent_service import AgentService
from agent_worker.types import LLMEvent, LLMEventType
from agent_worker.worker import FAILED_REPLY, AgentInput, AgentWorker

_TERMINAL = {LLMEventType.COMPLETED, LLMEventType.ERROR}
_INTERNAL = "provider at 10.0.0.7 returned 502 for key sk-test"
_REFUSAL = "This agent is not available to you."


class FailingAgent:
    """An AgentPort that optionally says something, then fails `how`."""

    def __init__(self, *, says: str = "", how: str = "raises"):
        self.says, self.how = says, how

    async def run_turn(self, plan):
        if self.says:
            yield LLMEvent(type=LLMEventType.DELTA, content=self.says)
        if self.how == "reports":
            yield LLMEvent(type=LLMEventType.ERROR, content="model provider unavailable")
            return
        if self.how == "refuses":
            raise UserFacingError(_REFUSAL)
        raise RuntimeError(_INTERNAL)


class UnplannablePlanner:
    """A planner that cannot plan the turn (agent-service unreachable, say)."""

    async def plan(self, context, run_ctx):
        raise ConnectionError(_INTERNAL)


class History:
    async def fetch(self, *args, **kwargs):
        return []

    async def wait_for_prior_turns(self, *args, **kwargs):
        return None


class Events:
    def __init__(self):
        self.published: list[LLMEvent] = []
        self.finalized = 0

    async def publish(self, channel, event):
        self.published.append(event)

    async def finalize(self, channel):
        self.finalized += 1


class Checkpoints:
    def __init__(self):
        self.envelopes = []

    async def publish(self, envelope):
        self.envelopes.append(envelope)


class Message:
    def __init__(self):
        self.body = AgentInput(run_id="run-1", conversation_id="c-1", user_id="u-1").model_dump_json().encode()
        self.acked = False

    async def ack(self):
        self.acked = True

    async def nack(self, requeue=False):
        raise AssertionError("a failed run is acked, never nacked")


async def _fail(service: AgentService):
    events, checkpoints, message = Events(), Checkpoints(), Message()
    worker = AgentWorker(agent_service=service, history=History(), events=events, checkpoints=checkpoints)
    await worker._handle(message)
    return events, checkpoints, message


def _terminal(events: Events) -> LLMEvent:
    [terminal] = [e for e in events.published if e.type in _TERMINAL]
    return terminal


@pytest.mark.parametrize("how", ["reports", "raises", "refuses"])
@pytest.mark.parametrize("says", ["", "Half an answer"])
async def test_a_failed_run_ends_with_exactly_one_terminal_error(how, says):
    events, checkpoints, message = await _fail(AgentService(FailingAgent(says=says, how=how)))

    live_terminal = [e for e in events.published if e.type in _TERMINAL]
    assert [e.type for e in live_terminal] == [LLMEventType.ERROR]
    assert events.published[-1] is live_terminal[0] and events.finalized >= 1

    durable = [env.event.type for env in checkpoints.envelopes]
    assert durable.count(LLMEventType.ERROR) == 1 and LLMEventType.COMPLETED not in durable
    assert [env.seq for env in checkpoints.envelopes] == list(range(len(checkpoints.envelopes)))
    assert message.acked


@pytest.mark.parametrize("says", ["", "Half an answer"])
async def test_the_user_reads_a_fixed_message_never_the_exception(says):
    events, checkpoints, _ = await _fail(AgentService(FailingAgent(says=says, how="raises")))
    assert _terminal(events).content == FAILED_REPLY
    shown = [e.model_dump_json() for e in events.published]
    stored = [env.model_dump_json() for env in checkpoints.envelopes]
    assert not any("10.0.0.7" in text or "sk-test" in text for text in shown + stored)


async def test_a_user_facing_failure_is_shown_as_written():
    events, checkpoints, _ = await _fail(AgentService(FailingAgent(how="refuses")))
    assert _terminal(events).content == _REFUSAL
    assert checkpoints.envelopes[-1].event.content == _REFUSAL


async def test_a_turn_that_cannot_be_planned_ends_in_one_error_too():
    events, checkpoints, message = await _fail(AgentService(FailingAgent(), planner=UnplannablePlanner()))
    assert [e.type for e in events.published] == [LLMEventType.START, LLMEventType.ERROR]
    assert events.published[-1].content == FAILED_REPLY
    assert [env.event.type for env in checkpoints.envelopes] == [LLMEventType.ERROR] and message.acked


async def test_ambiguous_checkpoint_publish_leaves_delivery_unsettled():
    class UnconfirmedCheckpoint(Checkpoints):
        async def publish(self, envelope):
            self.envelopes.append(envelope)
            raise CheckpointDeliveryError("lost confirmation")

    events, checkpoints, message = Events(), UnconfirmedCheckpoint(), Message()
    worker = AgentWorker(
        agent_service=AgentService(agent=FailingAgent(how="reports"), planner=None),
        history=History(), events=events, checkpoints=checkpoints,
    )

    with pytest.raises(CheckpointDeliveryError):
        await worker._handle(message)

    assert len(checkpoints.envelopes) == 1
    assert not any(event.type in _TERMINAL for event in events.published)
    assert not message.acked


@pytest.mark.parametrize("claim", [b"started", b"finished"])
async def test_duplicate_delivery_does_not_restart_inference(claim):
    class Claims:
        async def begin(self, run_id):
            return claim

    class DuplicateMessage(Message):
        rejected = False

        async def reject(self, reason):
            assert reason == "run_already_started"
            self.rejected = True

    events, checkpoints, message = Events(), Checkpoints(), DuplicateMessage()
    worker = AgentWorker(
        agent_service=AgentService(agent=FailingAgent(), planner=None),
        history=History(), events=events, checkpoints=checkpoints, claims=Claims(),
    )
    await worker._handle(message)

    assert not events.published and not checkpoints.envelopes
    assert message.acked == (claim == b"finished")
    assert message.rejected == (claim == b"started")
