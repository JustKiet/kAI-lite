"""Bound the replayed history before it reaches the model.

Replaying an entire conversation every turn makes cost grow quadratically in
turn count and eventually exceeds the context window — after which *every*
subsequent turn fails permanently. Persisted tool results are usually the bulk
of it (file dumps, MCP payloads), so they are truncated harder than prose.

The subtle part is the window itself. Slicing a message list at an arbitrary
offset can cut between an assistant message declaring `tool_calls` and the tool
results answering them. Providers reject **both** halves of that break:

  * a tool result whose `tool_call_id` was never declared, and
  * an assistant `tool_calls` that is never answered.

So `prepare_context` windows, then *repairs* — it drops orphaned results and
strips unanswered calls. `to_langchain_messages` carries `tool_calls` through;
this module guarantees the pairs it carries are intact.

A stopped run leaves exactly that shape behind — an assistant turn whose tool
calls were never answered — so the repair is also what makes interrupted turns
safe to replay. The final pass then annotates those turns so the model knows the
text it is reading was cut off rather than concluded.
"""

from __future__ import annotations

from agent_worker.types import (
    AssistantMessage,
    Message,
    ToolMessage,
    UserMessage,
)


_INTERRUPTED_MARKER = (
    "[The user interrupted this response before it finished. "
    "The text above is incomplete.]"
)


def _truncate_tool_result(message: ToolMessage, limit: int) -> ToolMessage:
    """Clip an oversized tool result, leaving a visible marker for the model."""
    if limit <= 0 or len(message.content) <= limit:
        return message
    dropped = len(message.content) - limit
    return message.model_copy(
        update={
            "content": (
                f"{message.content[:limit]}\n\n"
                f"…[truncated {dropped} characters of tool output]"
            )
        }
    )


def _window(messages: list[Message], max_messages: int) -> list[Message]:
    """Keep the most recent `max_messages`, preferring to start at a user turn.

    Starting at a user message keeps whole assistant/tool groups together, which
    means the repair pass below usually has nothing to do.
    """
    if max_messages <= 0 or len(messages) <= max_messages:
        return list(messages)

    window = messages[-max_messages:]
    for index, message in enumerate(window):
        if isinstance(message, UserMessage):
            return list(window[index:])
    # No user turn in range (e.g. a very long tool sequence) — keep the raw
    # slice and let _repair_tool_pairing drop whatever dangles.
    return list(window)


def _repair_tool_pairing(messages: list[Message]) -> list[Message]:
    """Drop orphaned tool results and strip unanswered tool calls."""
    resolved_ids = {
        m.tool_call_id
        for m in messages
        if isinstance(m, ToolMessage) and m.tool_call_id
    }

    declared_ids: set[str] = set()
    out: list[Message] = []

    for message in messages:
        if isinstance(message, AssistantMessage) and message.tool_calls:
            kept = [tc for tc in message.tool_calls if tc.id in resolved_ids]
            if len(kept) != len(message.tool_calls):
                message = message.model_copy(
                    update={"tool_calls": kept or None}
                )
            declared_ids.update(tc.id for tc in kept)
            # An assistant turn that was *only* unanswered tool calls has
            # nothing left to contribute.
            if not kept and not message.content.strip():
                continue
        elif isinstance(message, ToolMessage):
            # Iteration is chronological, so `declared_ids` already holds every
            # call declared before this result.
            if not message.tool_call_id or message.tool_call_id not in declared_ids:
                continue
        out.append(message)

    return out


def _mark_interrupted(messages: list[Message]) -> list[Message]:
    """Tell the model which assistant turns the user cut short.

    Without this a truncated half-sentence reads as a complete thought, and the
    model has no way to know why it stopped or that "continue" is a sensible
    thing to be asked next.

    Runs **last**, after `_repair_tool_pairing`, and that order is load-bearing.
    Appending the marker earlier makes the row's content non-empty, so the
    repair's `if not kept and not message.content.strip(): continue` stops
    firing — and an assistant turn that was nothing but unanswered tool calls,
    exactly what the repair exists to delete, would survive into the prompt as a
    bare "[interrupted]" note.
    """
    out: list[Message] = []
    for message in messages:
        if isinstance(message, AssistantMessage) and message.interrupted:
            body = message.content.strip()
            message = message.model_copy(
                update={
                    "content": (
                        f"{message.content}\n\n{_INTERRUPTED_MARKER}"
                        if body
                        else _INTERRUPTED_MARKER
                    )
                }
            )
        out.append(message)
    return out


def prepare_context(
    messages: list[Message],
    *,
    max_messages: int,
    tool_result_max_chars: int,
) -> list[Message]:
    """Truncate tool output, window to recent turns, repair pairing, then mark
    interrupted turns.

    Returns a new list; input messages are never mutated in place — the marker
    exists only in the copy handed to the model, never in storage or the UI.
    """
    truncated: list[Message] = [
        _truncate_tool_result(m, tool_result_max_chars)
        if isinstance(m, ToolMessage)
        else m
        for m in messages
    ]
    return _mark_interrupted(_repair_tool_pairing(_window(truncated, max_messages)))
