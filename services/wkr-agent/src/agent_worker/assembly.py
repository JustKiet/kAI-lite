"""Assembles a streamed event sequence into the assistant turn's content blocks.

Ported in spirit from `agensus_v2/agents/service.py` (the content-block
assembly), but run worker-side so the terminal COMPLETED event carries the
finished blocks + artifacts + citations. The conversation service then persists
that COMPLETED payload — keeping the durable checkpoint queue free of the
token-level DELTA flood.
"""

import uuid

from agent_worker.types import (
    ArtifactRef,
    Citation,
    ContentBlock,
    ImageContentBlock,
    LLMEvent,
    LLMEventType,
    TextContentBlock,
    TraceContentBlock,
    TraceStep,
)


def _new_id() -> str:
    return str(uuid.uuid4())


class ContentBlockAssembler:
    """Observe each streamed event, then finalize the COMPLETED event.

    Merges consecutive DELTA text into one TextContentBlock; groups tool
    interactions into a TraceContentBlock (pending → resolved); appends
    ImageContentBlocks for image artifacts. Order of blocks reflects the
    chronological stream.
    """

    def __init__(self) -> None:
        self._blocks: list[ContentBlock] = []
        self._full_text: list[str] = []
        self._active_text: TextContentBlock | None = None
        self._active_trace: TraceContentBlock | None = None
        self._steps_by_id: dict[str, TraceStep] = {}
        self._artifacts: list[ArtifactRef] = []
        self._artifact_ids: set[str] = set()
        self._citations: list[Citation] = []
        self._clock = 0

    def _tick(self) -> int:
        self._clock += 1
        return self._clock

    def observe(self, event: LLMEvent) -> None:
        if event.type == LLMEventType.DELTA:
            if event.content:
                self._push_text(event.content)
        elif event.type == LLMEventType.TOOL_CALL:
            self._push_tool_call(event)
        elif event.type == LLMEventType.TOOL_RESULT:
            self._push_tool_result(event)
        elif event.type == LLMEventType.ARTIFACT:
            self._push_artifacts(event)
        elif event.type == LLMEventType.CITATIONS:
            if event.citations:
                self._citations.extend(event.citations)

    def has_output(self) -> bool:
        """True when this run produced something worth persisting as a turn.

        Consulted only on the interrupt path, to decide between materializing a
        partial turn and keeping the old "stopped with nothing to show → no chat
        rows" behavior. Every observable event appends to `_blocks`
        (`_push_text`, `_push_tool_call`, `_push_tool_result`, and image
        artifacts), so `_blocks` is the complete signal — except that a single
        whitespace DELTA would open a non-empty TextContentBlock, hence the
        `.strip()` on text blocks only.

        A trace-only partial deliberately counts: "you stopped it while `search`
        was still running" is worth keeping for a slow tool.
        """
        if self._artifacts or self._citations:
            return True
        return any(
            bool(block.content.strip())
            if isinstance(block, TextContentBlock)
            else True
            for block in self._blocks
        )

    def finalize(self, completed: LLMEvent) -> LLMEvent:
        """Enrich and return the terminal event (COMPLETED or INTERRUPTED)."""
        if not completed.content:
            completed.content = "".join(self._full_text)
        completed.content_blocks = self._blocks or None
        if self._artifacts:
            completed.artifacts = self._artifacts
        if self._citations:
            completed.citations = self._citations
        return completed

    # ── internals ────────────────────────────────────────────────────

    def _push_text(self, text: str) -> None:
        self._full_text.append(text)
        # Text resuming closes any open trace group.
        self._active_trace = None
        if self._active_text is None:
            self._active_text = TextContentBlock(id=_new_id(), content=text)
            self._blocks.append(self._active_text)
        else:
            self._active_text.content += text

    def _ensure_trace(self) -> TraceContentBlock:
        # A tool call closes the open text block.
        self._active_text = None
        if self._active_trace is None:
            self._active_trace = TraceContentBlock(id=_new_id(), steps=[])
            self._blocks.append(self._active_trace)
        return self._active_trace

    def _push_tool_call(self, event: LLMEvent) -> None:
        trace = self._ensure_trace()
        calls = list(event.tool_calls or [])
        if calls:
            for tc in calls:
                step = TraceStep(
                    id=tc.id,
                    type="TOOL_CALL",
                    status="pending",
                    toolName=tc.name,
                    arguments=tc.arguments,
                    connectorName=tc.connector_name,
                    connectorSlug=tc.connector_slug,
                    timestamp=self._tick(),
                )
                trace.steps.append(step)
                self._steps_by_id[tc.id] = step
        else:
            # Fallback for agents that emit tool_name/content without a ToolCall.
            sid = event.tool_call_id or _new_id()
            step = TraceStep(
                id=sid,
                type="TOOL_CALL",
                status="pending",
                toolName=event.tool_name or "tool",
                arguments=None,
                timestamp=self._tick(),
            )
            trace.steps.append(step)
            self._steps_by_id[sid] = step

    def _push_tool_result(self, event: LLMEvent) -> None:
        step = self._steps_by_id.get(event.tool_call_id or "")
        if step is not None:
            step.status = "resolved"
            step.resultContent = event.content
            return
        # Orphan result — attach to the active/new trace group.
        trace = self._ensure_trace()
        trace.steps.append(
            TraceStep(
                id=event.tool_call_id or _new_id(),
                type="TOOL_RESULT",
                status="resolved",
                toolName=event.tool_name or "tool",
                resultContent=event.content,
                timestamp=self._tick(),
            )
        )

    def _push_artifacts(self, event: LLMEvent) -> None:
        for artifact in event.artifacts or []:
            if artifact.blob_id in self._artifact_ids:
                continue
            self._artifact_ids.add(artifact.blob_id)
            self._artifacts.append(artifact)
            if artifact.kind == "image":
                # Close text so the image lands at its chronological position.
                self._active_text = None
                self._active_trace = None
                self._blocks.append(
                    ImageContentBlock(
                        id=_new_id(), blobId=artifact.blob_id, alt=artifact.name
                    )
                )
