import asyncio
from typing import AsyncGenerator

from agent_worker.ports.agent import AgentPort
from agent_worker.turn_plan import TurnPlan
from agent_worker.types import LLMEvent, LLMEventType, UserMessage


class EchoAgent(AgentPort):
    """A canned streaming agent for exercising the pipeline without a live LLM.

    It emits a few DELTA tokens echoing the last user message, then COMPLETED
    (AgentService sends START) — enough to drive the JetStream -> Redis ->
    client path end to end.
    """

    async def run_turn(self, plan: TurnPlan) -> AsyncGenerator[LLMEvent, None]:
        last_user = next(
            (m.content for m in reversed(plan.context) if isinstance(m, UserMessage)),
            "",
        )
        reply = f"Echo: {last_user}".strip()

        for token in reply.split(" "):
            await asyncio.sleep(0.05)
            yield LLMEvent(type=LLMEventType.DELTA, content=token + " ")
        yield LLMEvent(type=LLMEventType.COMPLETED, content=reply)
