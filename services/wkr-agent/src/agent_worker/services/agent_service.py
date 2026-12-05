from __future__ import annotations

from typing import TYPE_CHECKING, AsyncGenerator

from agent_worker.assembly import ContentBlockAssembler
from agent_worker.ports.agent import AgentPort
from agent_worker.turn_plan import TurnPlan
from agent_worker.types import LLMEvent, LLMEventType, Message, RunContext

if TYPE_CHECKING:
    from agent_worker.services.turn_planner import TurnPlanner


class AgentService:
    """Runs one turn: plan it, then let the agent answer the plan.

    Without a planner (the echo agent) the turn runs on an unplanned
    `TurnPlan`, so a mock run looks nothing up.
    """

    def __init__(self, agent: AgentPort, planner: TurnPlanner | None = None):
        self._agent = agent
        self._planner = planner

    async def run(
        self,
        context: list[Message],
        run_ctx: RunContext,
        assembler: ContentBlockAssembler | None = None,
    ) -> AsyncGenerator[LLMEvent, None]:
        """Stream the turn's events, assembling content blocks as they flow.

        START goes out before planning, so a client sees the run begin even
        while the planner is still opening a sandbox. Missing connectors are
        announced next, before the agent says anything.

        Failures are not caught here: a plan that cannot be made (an agent the
        user cannot use, agent-service unreachable) or an agent that fails
        raises to the worker unchanged, which ends the run in one ERROR. Not
        wrapping keeps a `UserFacingError` recognizable there.

        Every event is still yielded verbatim for live client streaming; the
        assembler additionally accumulates text / tool traces / artifacts and
        bakes them into the terminal COMPLETED event so the conversation
        service can persist the finished assistant turn.

        The caller may pass its own `assembler` so the accumulated partial
        survives cancellation. This generator cannot publish the partial itself:
        a cancelled task finalizes the generator with GeneratorExit, and yielding
        from its except/finally raises "async generator ignored GeneratorExit".
        Nor can the assembler live on `self` — AgentService is a DI singleton, so
        per-run state here would interleave concurrent runs. See
        `AgentWorker._run_inference`, which owns it as a per-run local.
        """
        if assembler is None:
            assembler = ContentBlockAssembler()
        yield LLMEvent(type=LLMEventType.START)
        plan = await self._plan(context, run_ctx)
        if plan.missing_connectors:
            # Say what to connect, rather than the model silently lacking a
            # capability it was told it had.
            yield LLMEvent(type=LLMEventType.CONNECTORS_REQUIRED, required_connectors=plan.missing_connectors)
        async for event in self._agent.run_turn(plan):
            if event.type == LLMEventType.COMPLETED:
                yield assembler.finalize(event)
            else:
                assembler.observe(event)
                yield event

    async def _plan(self, context: list[Message], run_ctx: RunContext) -> TurnPlan:
        if self._planner is None:
            return TurnPlan.unplanned(context, run_ctx)
        return await self._planner.plan(context, run_ctx)
