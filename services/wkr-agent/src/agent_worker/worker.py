import asyncio
import logging

from kai_queue import Broker, Delivery
from pydantic import AliasChoices, BaseModel, Field

from agent_worker.assembly import ContentBlockAssembler
from agent_worker.config import settings as st
from agent_worker.errors import UserFacingError
from agent_worker.history import prepare_context
from agent_worker.ports.cancellation import CancellationListenerPort
from agent_worker.ports.checkpoint import CheckpointDeliveryError, CheckpointPublisherPort
from agent_worker.ports.events import EventPublisherPort
from agent_worker.ports.history import ConversationHistoryPort
from agent_worker.services.agent_service import AgentService
from agent_worker.adapters.jetstream_sandbox_cleanup import SandboxCleanupConsumer
from agent_worker.adapters.redis_run_claims import RedisRunClaims
from agent_worker.types import (
    CheckpointEnvelope,
    DocumentMention,
    LLMEvent,
    LLMEventType,
    Message,
    PageContext,
    RunContext,
)

logger = logging.getLogger(__name__)

# Events worth persisting as checkpoints: every tool interaction, artifacts,
# and the terminal outcome. ARTIFACT is included so artifact refs are durably
# logged even if a run dies before COMPLETED.
CHECKPOINT_TYPES: frozenset[LLMEventType] = frozenset(
    {
        LLMEventType.TOOL_CALL,
        LLMEventType.TOOL_RESULT,
        LLMEventType.ARTIFACT,
        LLMEventType.COMPLETED,
        LLMEventType.ERROR,
    }
)

# After either of these, no further events will be published for the run. An
# interrupted run terminates as COMPLETED carrying `stop_reason` — see
# `_record_interrupt` and the note on LLMEvent.stop_reason.
_TERMINAL_TYPES: frozenset[LLMEventType] = frozenset(
    {LLMEventType.COMPLETED, LLMEventType.ERROR}
)

# The terminal ERROR for a run stopped before it produced anything, by
# stop_reason. (One that produced something is saved as a partial reply.)
_STOPPED_EMPTY: dict[str, str] = {
    "cancelled": "Stopped before the agent replied.",
    "timeout": f"The agent didn't finish within {st.RUN_TIME_LIMIT_SECONDS / 60:g} minutes.",
    "shutdown": "The server restarted before the agent replied. Try again.",
}

# The terminal ERROR for a run that failed, unless the failure was a
# UserFacingError. Exception text is never shown: it can carry internal hosts,
# ids or provider responses. Worded to match none of the desktop app's
# error-kind rules (chat model/errors.ts), so it shows as a plain failure.
FAILED_REPLY = "The agent ran into a problem and couldn't finish its reply. Try again."


class AgentInput(BaseModel):
    """One inference request off `llm_queue`.

    `seed_messages` is a **fallback context source, not an addition**. The normal
    path (chat-service) persists the user turn and sends nothing here — the worker
    replays from conversation-service, which keeps the durable log and the model's
    context identical. Seeds exist so dev tooling
    (`scripts/publish_query.py`, `USE_MOCK_HISTORY=true`) can drive a run with no
    conversation-service at all.

    They are deliberately *not* merged with persisted history. Merging would mean
    two sources of truth: the user turn would double up (chat-service persists it
    before publishing, so it is already in history), and anything supplied here
    reaches the model while never being persisted — making the checkpoint log an
    unreliable record of what the model actually saw. See `resolve_context`.
    """

    run_id: str
    conversation_id: str
    user_id: str
    # Accepts the legacy `messages` key so in-flight queue payloads published by
    # an older chat-service still parse during a rolling deploy.
    seed_messages: list[Message] = Field(
        default_factory=list,
        validation_alias=AliasChoices("seed_messages", "messages"),
    )
    # Selects the stored AgentConfig to run with; None → static env fallback.
    agent_id: str | None = None
    # The turn this run answers. Lets the worker wait for earlier turns to finish
    # writing before replaying history. None → no wait (dev/replay path).
    turn_seq: int | None = None
    # Per-turn hints for the model only — never persisted, so the checkpoint
    # log stays a record of the conversation, not of the screen it came from.
    mentioned_documents: list[DocumentMention] = Field(default_factory=list)
    page_context: PageContext | None = None


def resolve_context(
    history: list[Message], seed_messages: list[Message], run_id: str
) -> list[Message]:
    """Pick exactly one context source: persisted history, else seeds.

    Persisted history always wins. An empty history is unambiguous — a failed
    fetch raises rather than returning `[]` — so falling back on empty is safe.
    """
    if history:
        if seed_messages:
            logger.warning(
                "Run %s supplied %d seed message(s) but %d persisted message(s) "
                "exist; ignoring the seeds. Seeds are only for runs with no "
                "conversation history (see AgentInput).",
                run_id,
                len(seed_messages),
                len(history),
            )
        return history
    return seed_messages


class AgentWorker:
    """Consumes inference requests, streams events to Redis, and persists
    checkpoint-worthy events to the checkpoint queue.

    Runs up to `WORKER_CONCURRENCY` inferences at once. Concurrency is safe
    because `_handle` owns everything mutable about a run: `seq` is a local, the
    Redis channel is per-run, and the agent object is stateless per call. The
    local pull limit bounds active work, while the durable consumer bounds
    unacknowledged deliveries across workers.
    """

    def __init__(
        self,
        agent_service: AgentService,
        history: ConversationHistoryPort,
        events: EventPublisherPort,
        checkpoints: CheckpointPublisherPort,
        cancellations: CancellationListenerPort | None = None,
        sandbox_cleanup: SandboxCleanupConsumer | None = None,
        broker: Broker | None = None,
        claims: RedisRunClaims | None = None,
    ) -> None:
        self._service = agent_service
        self._history = history
        self._events = events
        self._checkpoints = checkpoints
        self._cancellations = cancellations
        self._sandbox_cleanup = sandbox_cleanup
        self._cleanup_task: asyncio.Task[None] | None = None
        self._broker = broker
        self._claims = claims
        self._deliveries: set[asyncio.Task[None]] = set()
        self._cleanup_deliveries: set[asyncio.Task[None]] = set()
        # In-flight runs, so a cancellation signal can find its task.
        self._runs: dict[str, asyncio.Task[None]] = {}
        # Runs already told to stop. asyncio.shield only survives the *first*
        # cancellation — a second one raises in the frame awaiting the shield,
        # which would abandon `_record_interrupt` partway and lose the partial.
        self._cancelling: set[str] = set()
        # Why each stopping run was stopped ("cancelled" or "timeout"), for the
        # stop_reason its partial reply is saved with.
        self._stop_reasons: dict[str, str] = {}
        # True once close() starts, so a drained run reports "shutdown" rather
        # than blaming a user who never pressed stop.
        self._draining = False
        self._cancel_listener: asyncio.Task[None] | None = None

    async def run(self) -> None:
        if self._broker is None:
            raise RuntimeError("JetStream broker is required")
        if self._cancellations is not None:
            self._cancel_listener = asyncio.create_task(self._listen_for_cancellations())
        if self._sandbox_cleanup is not None:
            self._cleanup_task = asyncio.create_task(
                self._sandbox_cleanup.run(self._broker, self._cleanup_deliveries)
            )
        await self._broker.consume(st.LLM_QUEUE, st.WORKER_CONCURRENCY, self._handle, self._deliveries)

    async def _listen_for_cancellations(self) -> None:
        assert self._cancellations is not None
        try:
            await self._cancellations.listen(self._cancel_run)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - never let this kill the worker
            logger.exception("Cancellation listener stopped")

    def _cancel_run(self, run_id: str) -> None:
        self._stop_run(run_id, "cancelled")

    def _stop_run(self, run_id: str, reason: str) -> None:
        task = self._runs.get(run_id)
        if task is None or task.done():
            return
        # Idempotent: a duplicate llm:cancel (or a stop racing the time limit)
        # must not cancel a task that is already inside its shielded interrupt
        # handler. The first reason wins.
        if run_id in self._cancelling:
            logger.debug("Run %s is already stopping; ignoring %s", run_id, reason)
            return
        self._cancelling.add(run_id)
        self._stop_reasons[run_id] = reason
        if reason == "timeout":
            logger.warning("Run %s hit its %ss time limit; stopping it", run_id, st.RUN_TIME_LIMIT_SECONDS)
        else:
            logger.info("Stopping run %s at the user's request", run_id)
        task.cancel()

    async def _handle(self, message: Delivery) -> None:
        try:
            agent_input = AgentInput.model_validate_json(message.body.decode("utf-8"))
        except Exception:  # noqa: BLE001
            logger.exception("Dropping unparseable message")
            await message.reject("unreadable_agent_input")
            return

        run_id = agent_input.run_id
        if self._claims is not None:
            state = await self._claims.begin(run_id)
            if state == b"finished":
                await message.ack()
                return
            if state == b"started":
                logger.warning("Delivery for run %s arrived after execution started", run_id)
                await message.reject("run_already_started")
                return
        current = asyncio.current_task()
        if current is not None:
            self._runs[run_id] = current
        limit = asyncio.get_running_loop().call_later(
            st.RUN_TIME_LIMIT_SECONDS, self._stop_run, run_id, "timeout"
        )
        try:
            await self._run_inference(agent_input, message)
        finally:
            limit.cancel()
            self._runs.pop(run_id, None)
            self._cancelling.discard(run_id)
            self._stop_reasons.pop(run_id, None)

    async def _run_inference(
        self, agent_input: AgentInput, message: Delivery
    ) -> None:
        channel_name = f"{st.EVENT_CHANNEL_PREFIX}{agent_input.run_id}"
        # Monotonic per-run sequence for the durable checkpoint log; lets the
        # consumer order events and dedupe redeliveries on (run_id, seq).
        seq = 0
        # Owned here, not inside AgentService.run, so a cancellation can still
        # read what the run produced. AgentService is a singleton and a cancelled
        # generator cannot yield, so this is the only place it can safely live.
        assembler = ContentBlockAssembler()
        # Set once a terminal event has been relayed. Without it, a cancel
        # arriving between COMPLETED and message.ack() records a *second*
        # terminal event, leaving the run both materialized and failed.
        terminal_sent = False
        try:
            if agent_input.turn_seq:
                # Materialization is asynchronous: without this, a fast follow-up
                # turn can replay a transcript that is missing the previous reply,
                # and the agent appears to forget what it just said.
                await self._history.wait_for_prior_turns(
                    agent_input.conversation_id,
                    agent_input.user_id,
                    agent_input.turn_seq,
                    st.PRIOR_TURN_WAIT_SECONDS,
                )
            history = await self._history.fetch(
                agent_input.conversation_id,
                agent_input.user_id,
                limit=st.HISTORY_MAX_MESSAGES or None,
            )
            # Exactly one source of truth for context — never a merge.
            source = resolve_context(
                history, agent_input.seed_messages, agent_input.run_id
            )
            # Bound what reaches the model, keeping tool_call/tool_result pairs
            # intact (see history.prepare_context).
            context = prepare_context(
                source,
                max_messages=st.HISTORY_MAX_MESSAGES,
                tool_result_max_chars=st.HISTORY_TOOL_RESULT_MAX_CHARS,
            )

            run_ctx = RunContext(
                run_id=agent_input.run_id,
                conversation_id=agent_input.conversation_id,
                user_id=agent_input.user_id,
                agent_id=agent_input.agent_id,
                mentioned_documents=agent_input.mentioned_documents,
                page_context=agent_input.page_context,
            )
            async for event in self._service.run(context, run_ctx, assembler):
                event.conversation_id = agent_input.conversation_id
                cancelled = False
                if event.type in CHECKPOINT_TYPES:
                    pending = asyncio.create_task(self._checkpoints.publish(
                        CheckpointEnvelope(
                            run_id=agent_input.run_id,
                            conversation_id=agent_input.conversation_id,
                            user_id=agent_input.user_id,
                            seq=seq,
                            event=event,
                        )
                    ))
                    try:
                        await asyncio.shield(pending)
                    except asyncio.CancelledError:
                        # Finish confirming this sequence before reserving the
                        # next one for a partial reply or terminal error.
                        await pending
                        cancelled = True
                    seq += 1
                if event.type in _TERMINAL_TYPES:
                    terminal_sent = True
                await self._events.publish(channel_name, event)
                if event.type in _TERMINAL_TYPES:
                    await self._events.finalize(channel_name)
                if cancelled:
                    raise asyncio.CancelledError
        except asyncio.CancelledError:
            # The user stopped the run, it hit RUN_TIME_LIMIT_SECONDS, or we are
            # draining. Keep whatever it produced (see _record_interrupt), then
            # ack: redelivering would only burn tokens generating it again.
            logger.info("Run %s stopped", agent_input.run_id)
            if not terminal_sent:
                await self._record_interrupt(agent_input, seq, assembler)
            await self._ack_run(agent_input.run_id, message)
            raise
        except CheckpointDeliveryError:
            # The broker may have stored this checkpoint before the reply was
            # lost. Preserve the original delivery and avoid a conflicting event.
            raise
        except Exception as exc:  # noqa: BLE001 - the run's one error boundary
            # Everything below the worker raises instead of reporting, so this
            # is where a failed run gets its single terminal ERROR. The user
            # reads a UserFacingError's own message, else a fixed one; the
            # exception itself only goes to the log.
            logger.exception("Inference failed for run %s", agent_input.run_id)
            if not terminal_sent:
                detail = str(exc) if isinstance(exc, UserFacingError) else FAILED_REPLY
                await self._record_terminal_error(agent_input, seq, detail)
        await self._ack_run(agent_input.run_id, message)

    async def _ack_run(self, run_id: str, message: Delivery) -> None:
        if self._claims is not None:
            await self._claims.finish(run_id)
        await message.ack()

    async def _record_interrupt(
        self, agent_input: AgentInput, seq: int, assembler: ContentBlockAssembler
    ) -> None:
        """Persist what a stopped run managed to produce.

        Emits a terminal COMPLETED carrying the partial text, the assembled
        content blocks / artifacts / citations, and `stop_reason`. The reason is
        what marks it interrupted; the type stays COMPLETED so any version of
        the checkpoint consumer can parse and materialize it (see the note on
        LLMEvent.stop_reason). A run that produced nothing recognisable falls
        back to the old behavior — a terminal ERROR, which writes no chat rows
        and leaves the conversation clean.

        Shielded as one unit rather than per-await: a cancellation landing
        between the stream publish and the checkpoint publish would lose the
        durable half, which is the only half that survives the Redis TTL.
        """
        reason = "shutdown" if self._draining else self._stop_reasons.get(agent_input.run_id, "cancelled")
        if not assembler.has_output():
            await self._record_terminal_error(agent_input, seq, _STOPPED_EMPTY[reason])
            return

        event = assembler.finalize(
            LLMEvent(
                type=LLMEventType.COMPLETED,
                conversation_id=agent_input.conversation_id,
                stop_reason=reason,
            )
        )
        channel_name = f"{st.EVENT_CHANNEL_PREFIX}{agent_input.run_id}"

        async def _publish() -> None:
            await self._checkpoints.publish(
                CheckpointEnvelope(
                    run_id=agent_input.run_id,
                    conversation_id=agent_input.conversation_id,
                    user_id=agent_input.user_id,
                    seq=seq,
                    event=event,
                )
            )
            await self._events.publish(channel_name, event)
            await self._events.finalize(channel_name)

        await asyncio.shield(_publish())
        logger.info(
            "Run %s interrupted; kept %d character(s) of partial output",
            agent_input.run_id,
            len(event.content),
        )

    async def _record_terminal_error(
        self, agent_input: AgentInput, seq: int, detail: str
    ) -> None:
        """Publish a terminal ERROR to the stream and the durable log.

        Shielded so a cancellation in flight still gets recorded rather than
        being interrupted partway through.
        """
        error = LLMEvent(
            type=LLMEventType.ERROR,
            content=detail,
            conversation_id=agent_input.conversation_id,
        )
        channel_name = f"{st.EVENT_CHANNEL_PREFIX}{agent_input.run_id}"

        async def _publish() -> None:
            await self._checkpoints.publish(
                CheckpointEnvelope(
                    run_id=agent_input.run_id,
                    conversation_id=agent_input.conversation_id,
                    user_id=agent_input.user_id,
                    seq=seq,
                    event=error,
                )
            )
            await self._events.publish(channel_name, error)
            await self._events.finalize(channel_name)

        await asyncio.shield(_publish())

    async def close(self) -> None:
        """Drain in-flight runs, then release the connection.

        Runs that outlast the drain window are cancelled, which takes the same
        path as a client stop: whatever they generated is persisted as an
        interrupted turn (`stop_reason="shutdown"`) and the queue message is
        acked. They are *not* redelivered — re-running an inference the user has
        already partly seen would bill for it twice and duplicate the reply.
        """
        self._draining = True
        if self._cancel_listener is not None:
            self._cancel_listener.cancel()
            self._cancel_listener = None
        if self._cleanup_task is not None:
            self._cleanup_task.cancel()
            await asyncio.gather(self._cleanup_task, return_exceptions=True)
            self._cleanup_task = None
        cleanup = tuple(self._cleanup_deliveries)
        for task in cleanup:
            task.cancel()
        await asyncio.gather(*cleanup, return_exceptions=True)

        in_flight = [t for t in self._deliveries | set(self._runs.values()) if not t.done()]
        if in_flight:
            logger.info(
                "Draining %d in-flight run(s), up to %.0fs",
                len(in_flight),
                st.WORKER_DRAIN_SECONDS,
            )
            _, pending = await asyncio.wait(
                in_flight, timeout=st.WORKER_DRAIN_SECONDS
            )
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)

        if self._cancellations is not None:
            await self._cancellations.close()
        if self._claims is not None:
            await self._claims.close()
