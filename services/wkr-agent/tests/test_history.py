"""prepare_context: truncation, windowing, tool-pairing repair, interrupt marking.

These pin the invariants the architecture review (F1/F2) verified by hand:
after any window, no tool result is orphaned and no tool call goes unanswered —
providers reject both.
"""

from agent_worker.history import prepare_context
from agent_worker.types import AssistantMessage, ToolCall, ToolMessage, UserMessage


def _call(cid: str) -> ToolCall:
    return ToolCall(id=cid, name="get_current_time", arguments={})


def _assert_pairing_intact(messages) -> None:
    declared: set[str] = set()
    answered: set[str] = set()
    for m in messages:
        if isinstance(m, AssistantMessage) and m.tool_calls:
            declared.update(tc.id for tc in m.tool_calls)
        if isinstance(m, ToolMessage):
            assert m.tool_call_id in declared, f"orphaned result {m.tool_call_id}"
            answered.add(m.tool_call_id)
    assert declared == answered, f"unanswered calls {declared - answered}"


def _turn(n: int, *, with_tool: bool = True) -> list:
    msgs = [UserMessage(content=f"q{n}")]
    if with_tool:
        msgs += [
            AssistantMessage(tool_calls=[_call(f"c{n}")]),
            ToolMessage(content=f"r{n}", tool_call_id=f"c{n}"),
        ]
    msgs.append(AssistantMessage(content=f"a{n}"))
    return msgs


def test_short_history_passes_through_unchanged():
    history = _turn(1)
    out = prepare_context(history, max_messages=40, tool_result_max_chars=4000)
    assert out == history
    assert out is not history  # always a new list


def test_window_prefers_to_start_at_a_user_turn():
    history = _turn(1) + _turn(2) + _turn(3)  # 12 messages
    out = prepare_context(history, max_messages=6, tool_result_max_chars=0)
    assert isinstance(out[0], UserMessage)
    assert out[0].content == "q3"
    _assert_pairing_intact(out)


def test_cut_mid_tool_group_drops_orphaned_result():
    # Window of 2 lands on [ToolMessage r1, AssistantMessage a1]: no user turn
    # in range, so the raw slice is kept and the orphan must be removed.
    history = _turn(1)
    out = prepare_context(history, max_messages=2, tool_result_max_chars=0)
    assert not any(isinstance(m, ToolMessage) for m in out)
    _assert_pairing_intact(out)


def test_unanswered_tool_call_is_stripped_and_empty_turn_dropped():
    history = [
        UserMessage(content="q"),
        AssistantMessage(tool_calls=[_call("never-answered")]),
    ]
    out = prepare_context(history, max_messages=0, tool_result_max_chars=0)
    assert out == [UserMessage(content="q")]


def test_partially_answered_calls_keep_only_answered_ones():
    history = [
        UserMessage(content="q"),
        AssistantMessage(content="working", tool_calls=[_call("a"), _call("b")]),
        ToolMessage(content="ra", tool_call_id="a"),
    ]
    out = prepare_context(history, max_messages=0, tool_result_max_chars=0)
    assistant = out[1]
    assert [tc.id for tc in assistant.tool_calls] == ["a"]
    _assert_pairing_intact(out)


def test_tool_result_truncation_marks_and_does_not_mutate_input():
    original = ToolMessage(content="x" * 50, tool_call_id="c1")
    history = [UserMessage(content="q"), AssistantMessage(tool_calls=[_call("c1")]), original]
    out = prepare_context(history, max_messages=0, tool_result_max_chars=10)
    assert out[2].content.startswith("x" * 10)
    assert "truncated 40 characters" in out[2].content
    assert original.content == "x" * 50


def test_interrupted_turn_gets_marker_only_in_the_copy():
    stopped = AssistantMessage(content="half a sen", interrupted=True)
    out = prepare_context(
        [UserMessage(content="q"), stopped], max_messages=0, tool_result_max_chars=0
    )
    assert out[1].content.startswith("half a sen")
    assert "interrupted" in out[1].content
    assert stopped.content == "half a sen"


def test_interrupted_turn_of_only_unanswered_calls_is_removed_not_marked():
    # The ordering hazard documented in _mark_interrupted: marking first would
    # make this turn non-empty and let it survive the repair.
    history = [
        UserMessage(content="q"),
        AssistantMessage(tool_calls=[_call("x")], interrupted=True),
    ]
    out = prepare_context(history, max_messages=0, tool_result_max_chars=0)
    assert out == [UserMessage(content="q")]


def test_pairing_holds_for_every_window_size():
    history = _turn(1) + _turn(2, with_tool=False) + _turn(3) + _turn(4)
    for size in range(1, len(history) + 1):
        out = prepare_context(history, max_messages=size, tool_result_max_chars=0)
        _assert_pairing_intact(out)
