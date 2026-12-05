"""Stopping a run early: the user's Stop, the run time limit, a worker drain.

Nobody watching is no longer a reason to stop — runs carry on in the
background — so these are the only ways a run ends early. Each one keeps what
the agent produced, tagged with a stop_reason that says why.
"""

import asyncio

import pytest

from agent_worker import worker as worker_mod
from agent_worker.types import LLMEvent, LLMEventType
from agent_worker.worker import AgentInput, AgentWorker


class FakeAgent:
    """Says `text` (if any), then works forever — unless `finish` is set."""

    def __init__(self, text: str = "Half an answer", finish: bool = False):
        self.text = text
        self.finish = finish
        self.started = asyncio.Event()

    async def run(self, context, run_ctx, assembler):
        if self.text:
            event = LLMEvent(type=LLMEventType.DELTA, content=self.text)
            assembler.observe(event)
            yield event
        self.started.set()
        if self.finish:
            yield assembler.finalize(LLMEvent(type=LLMEventType.COMPLETED))
            return
        await asyncio.Event().wait()


class FakeHistory:
    async def fetch(self, *args, **kwargs):
        return []

    async def wait_for_prior_turns(self, *args, **kwargs):
        return None


class FakeEvents:
    def __init__(self):
        self.published: list[LLMEvent] = []

    async def publish(self, channel, event):
        self.published.append(event)

    async def finalize(self, channel):
        pass

    async def close(self):
        pass


class FakeCheckpoints:
    def __init__(self):
        self.envelopes = []

    async def publish(self, envelope):
        self.envelopes.append(envelope)

    async def close(self):
        pass


class FakeMessage:
    def __init__(self, run_id: str):
        self.body = AgentInput(run_id=run_id, conversation_id="c-1", user_id="u-1").model_dump_json().encode()
        self.acked = False

    async def ack(self):
        self.acked = True

    async def nack(self, requeue=False):
        pass


@pytest.fixture
def parts():
    return FakeEvents(), FakeCheckpoints()


def _worker(agent, parts) -> AgentWorker:
    events, checkpoints = parts
    return AgentWorker(agent_service=agent, history=FakeHistory(), events=events, checkpoints=checkpoints)


async def _start(worker: AgentWorker, agent: FakeAgent, run_id: str = "run-1"):
    message = FakeMessage(run_id)
    task = asyncio.create_task(worker._handle(message))
    await asyncio.wait_for(agent.started.wait(), 2)
    return task, message


async def _stopped(task) -> None:
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 2)


async def test_the_time_limit_stops_a_run_and_keeps_its_partial_reply(parts, monkeypatch):
    monkeypatch.setattr(worker_mod.st, "RUN_TIME_LIMIT_SECONDS", 0.05)
    agent = FakeAgent()
    task, message = await _start(_worker(agent, parts), agent)
    await _stopped(task)

    events, checkpoints = parts
    last = events.published[-1]
    assert last.type is LLMEventType.COMPLETED and last.stop_reason == "timeout"
    assert "Half an answer" in last.content
    assert checkpoints.envelopes[-1].event.stop_reason == "timeout"  # the durable half too
    assert message.acked  # not redelivered: that would pay for it twice


async def test_the_users_stop_is_recorded_as_cancelled(parts):
    agent = FakeAgent()
    worker = _worker(agent, parts)
    task, _ = await _start(worker, agent)
    worker._cancel_run("run-1")
    await _stopped(task)
    assert parts[0].published[-1].stop_reason == "cancelled"


async def test_a_run_stopped_before_it_said_anything_ends_in_an_error_that_says_why(parts, monkeypatch):
    monkeypatch.setattr(worker_mod.st, "RUN_TIME_LIMIT_SECONDS", 0.05)
    agent = FakeAgent(text="")
    task, _ = await _start(_worker(agent, parts), agent)
    await _stopped(task)
    last = parts[0].published[-1]
    assert last.type is LLMEventType.ERROR and "didn't finish within 30 minutes" in last.content


async def test_the_first_reason_wins_when_stop_and_the_time_limit_race(parts):
    agent = FakeAgent()
    worker = _worker(agent, parts)
    task, _ = await _start(worker, agent)
    worker._stop_run("run-1", "timeout")
    worker._cancel_run("run-1")  # arrives while it is already stopping
    await _stopped(task)
    stops = [e for e in parts[0].published if e.type is LLMEventType.COMPLETED]
    assert [e.stop_reason for e in stops] == ["timeout"]  # one terminal, not two


async def test_a_run_that_finishes_in_time_is_not_stopped_later(parts, monkeypatch):
    monkeypatch.setattr(worker_mod.st, "RUN_TIME_LIMIT_SECONDS", 0.05)
    agent = FakeAgent(finish=True)
    worker = _worker(agent, parts)
    message = FakeMessage("run-1")
    await asyncio.wait_for(worker._handle(message), 2)
    await asyncio.sleep(0.1)  # past the limit
    completed = [e for e in parts[0].published if e.type is LLMEventType.COMPLETED]
    assert len(completed) == 1 and completed[0].stop_reason is None
    assert message.acked and not worker._runs and not worker._stop_reasons
