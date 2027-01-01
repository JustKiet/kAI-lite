"""The OpenAI chat model against raw Responses API events, through the real client."""

import asyncio
import json

import httpx
import pytest

from agent_worker import openai_chat
from agent_worker.openai_chat import ResilientChatOpenAI

RESPONSE = {"id": "resp_1", "object": "response", "created_at": 1, "model": "gpt-test", "output": [],
            "parallel_tool_calls": True, "tool_choice": "auto", "tools": []}
CREATED = {"type": "response.created", "response": {**RESPONSE, "status": "in_progress"}}
DELTA = {"type": "response.output_text.delta", "item_id": "msg_1", "output_index": 0, "content_index": 0,
         "delta": "All of it.", "logprobs": []}
TEXT_DONE = {"type": "response.output_text.done", "item_id": "msg_1", "output_index": 0, "content_index": 0,
             "text": "All of it.", "logprobs": []}
CALL = {"type": "response.output_item.added", "output_index": 1,
        "item": {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "look", "arguments": ""}}
CALL_ARGS = {"type": "response.function_call_arguments.delta", "item_id": "fc_1", "output_index": 1, "delta": "{}"}


def message_added(phase):
    return {"type": "response.output_item.added", "output_index": 0,
            "item": {"type": "message", "id": "msg_1", "role": "assistant", "status": "in_progress",
                     "content": [], "phase": phase}}


COMPLETED = {"type": "response.completed", "response": {
    **RESPONSE, "status": "completed",
    "output": [{"type": "message", "id": "msg_1", "role": "assistant", "status": "completed",
                "content": [{"type": "output_text", "text": "All of it.", "annotations": []}]}],
    "usage": {"input_tokens": 1, "output_tokens": 2, "total_tokens": 3,
              "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}}}}


class Body(httpx.AsyncByteStream):
    """Sends `events`, then closes, drops the connection or hangs."""

    def __init__(self, events, end, pause=0.0):
        self.events, self.end, self.pause, self.closed = events, end, pause, False

    async def __aiter__(self):
        for number, event in enumerate(self.events):
            if number:
                await asyncio.sleep(self.pause)
            yield f"event: {event['type']}\ndata: {json.dumps({**event, 'sequence_number': number})}\n\n".encode()
        if self.end == "drop":
            raise httpx.ReadError("")
        if self.end == "hang":
            await asyncio.sleep(3600)

    async def aclose(self):
        self.closed = True


async def ask(body):
    transport = httpx.MockTransport(
        lambda _: httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=body))
    async with httpx.AsyncClient(transport=transport) as client:
        model = ResilientChatOpenAI(model="gpt-test", api_key="test", base_url="http://model/v1",
                                    use_responses_api=True, http_async_client=client, max_retries=0, streaming=True)
        async with asyncio.timeout(5):
            return await model.ainvoke("hi")


@pytest.fixture(autouse=True)
def short_wait(monkeypatch):
    monkeypatch.setattr(openai_chat, "CLOSING_EVENT_SECONDS", 0.2)


@pytest.mark.parametrize("end", ["hang", "drop"])
async def test_keeps_a_finished_answer_when_the_stream_never_closes(end, caplog):
    body = Body([CREATED, message_added("final_answer"), DELTA, TEXT_DONE], end)
    assert (await ask(body)).text == "All of it."
    assert body.closed
    assert "never closed the stream" in caplog.text


async def test_a_normal_stream_is_unchanged(caplog):
    reply = await ask(Body([CREATED, DELTA, TEXT_DONE, COMPLETED], "close"))
    assert reply.text == "All of it."
    assert reply.usage_metadata["total_tokens"] == 3
    assert not caplog.records


@pytest.mark.parametrize("events", [
    [CREATED, DELTA],
    [CREATED, DELTA, TEXT_DONE, CALL, CALL_ARGS],
    [CREATED, message_added("commentary"), DELTA, TEXT_DONE],
], ids=["mid-text", "tool call", "commentary"])
async def test_an_unfinished_response_still_fails(events):
    with pytest.raises(httpx.ReadError):
        await ask(Body(events, "drop"))


async def test_a_slow_unfinished_response_is_not_cut_short():
    reply = await ask(Body([CREATED, message_added("commentary"), DELTA, TEXT_DONE, CALL, CALL_ARGS, COMPLETED],
                           "close", pause=0.3))
    assert [call["name"] for call in reply.tool_calls] == ["look"]
