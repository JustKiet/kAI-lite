"""Agent runtime parity: prompt assembly, per-turn injection, middlewares,
catalog-aware model parameters, skill sync and the per-conversation sandbox.

Ports the behaviour covered by agensus `test_skill_injection.py`,
`test_reasoning_effort.py::TestResolveForWire` and the prompt/injection paths
of `test_agent_chat_service_mentions.py`, against the worker's own types.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import openai
import pytest
from langchain_core.exceptions import ContextOverflowError
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage as LCToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.tools import StructuredTool
from langchain_mcp_adapters.client import MultiServerMCPClient
from deepagents.backends.protocol import ExecuteResponse
from deepagents.backends.sandbox import BaseSandbox
from langgraph.errors import GraphInterrupt

from agent_worker.adapters import http_toolset
from agent_worker.adapters.deepagents_agent import DeepAgentsAgent
from agent_worker.adapters.http_toolset import HttpToolset
from agent_worker.adapters.model_errors import CONVERSATION_TOO_LONG, MODEL_BUSY, PROVIDER_DECLINED
from agent_worker.config import settings as st
from agent_worker.errors import UserFacingError
from agent_worker.identity import IDENTITY_HEADER
from agent_worker.services.agent_service import AgentService
from agent_worker.services.turn_planner import TurnPlanner
from agent_worker.context.injection import (
    CTX_PAGE,
    CTX_SKILL,
    CTX_SKILL_ERROR,
    CTX_SKILL_TRUNCATED,
    InjectedContext,
    PAGE_CONTEXT_DATA_MAX_CHARS,
    insert_before_last_user,
    page_context_item,
    resolve_skill_mentions,
    to_messages,
)
from agent_worker.middlewares.image_tool import convert_block, process_result, relocate_tool_images
from agent_worker.middlewares.tool_exception import AgentToolExceptionMiddleware
from agent_worker.model import build_chat_model, reasoning_kwargs, resolve_reasoning_effort, supports_tools
from agent_worker.ports.agent_config import AgentConfigFetchError, AgentConfigPort, AgentUnavailableError
from agent_worker.ports.conversation_sandbox import ConversationSandboxPort
from agent_worker.ports.knowledge import KnowledgeDocument, KnowledgePort
from agent_worker.ports.model_catalog import ModelCatalogPort
from agent_worker.ports.sandbox import SandboxProvider
from agent_worker.ports.toolset import ToolsetPort
from agent_worker.ports.user_context import UserContextPort
from agent_worker.prompting import build_system_prompt, constitution
from agent_worker.skills_loader import SkillSandboxLoader
from agent_worker.types import (
    AgentConfig,
    AssistantMessage,
    ConnectorPromptRef,
    LLMEventType,
    ModelSpec,
    PageContext,
    RunContext,
    ToolCall,
    ToolMessage,
    Toolset,
    UserMessage,
)
from agent_worker.user_context import UserContext

# ── prompt ───────────────────────────────────────────────────────────────


def test_constitution_comes_first_and_the_agent_prompt_appears_once():
    prompt = build_system_prompt("Always answer in French.", has_sandbox=False)
    assert prompt.startswith("# CONSTITUTION")
    assert prompt.count("Always answer in French.") == 1
    assert prompt.index("END OF CONSTITUTION") < prompt.index("Always answer in French.")


def test_file_rules_name_display_media_only_with_a_sandbox_and_the_outputs_folder_always():
    without = build_system_prompt(None, has_sandbox=False)
    assert "display_media" not in without and "`execute`" not in without
    assert "`/workspace/outputs/<name>`" in without and "no code execution" in without
    with_sandbox = build_system_prompt(None, has_sandbox=True)
    assert with_sandbox.count("display_media(path=") == 1
    assert "/workspace/outputs/" in with_sandbox


def test_uploaded_files_are_listed_only_with_a_sandbox():
    assert "report.csv" not in build_system_prompt(None, has_sandbox=False, uploaded_files=["report.csv"])
    assert "/workspace/uploads/report.csv" in build_system_prompt(None, has_sandbox=True, uploaded_files=["report.csv"])


def test_the_product_name_is_configurable(monkeypatch):
    from agent_worker.config import settings as st

    monkeypatch.setattr(st, "ASSISTANT_PRODUCT_NAME", "Acme Copilot")
    assert "part of Acme Copilot" in constitution() and "Agensus" not in constitution()


# ── injection ────────────────────────────────────────────────────────────


def test_injected_context_is_a_declared_call_plus_its_results():
    msgs = to_messages([InjectedContext("a_ctx", "q1", "one"), InjectedContext("b_ctx", "q2", "two")])
    call, *results = msgs
    assert isinstance(call, AssistantMessage) and [c.name for c in call.tool_calls] == ["a_ctx", "b_ctx"]
    assert [r.tool_call_id for r in results] == [c.id for c in call.tool_calls]
    assert [r.content for r in results] == ["one", "two"]
    # Content travels once, in the result — not duplicated into the call args.
    assert all("content" not in c.arguments for c in call.tool_calls)


def test_injection_goes_immediately_before_this_turns_user_message():
    history = [UserMessage(content="old"), AssistantMessage(content="reply"), UserMessage(content="now")]
    injected = to_messages([InjectedContext("x", "q", "c")])
    out = insert_before_last_user(history, injected)
    assert [type(m).__name__ for m in out] == ["UserMessage", "AssistantMessage", "AssistantMessage", "ToolMessage", "UserMessage"]
    assert out[-1].content == "now"


def test_injection_without_a_user_message_is_appended():
    out = insert_before_last_user([AssistantMessage(content="a")], to_messages([InjectedContext("x", "q", "c")]))
    assert isinstance(out[-1], ToolMessage)


def test_page_context_is_a_hint_with_a_capped_snapshot():
    page = PageContext(pathname="/docs/1", type="document", title="Plan", summary="Q3 plan", data={"blob": "x" * 10_000})
    item = page_context_item(page)
    assert item.context_name == CTX_PAGE and item.query == "/docs/1"
    assert "Page: Plan (/docs/1)" in item.content and "do NOT assume" in item.content
    assert "…(truncated)" in item.content
    assert len(item.content) < PAGE_CONTEXT_DATA_MAX_CHARS + 1_000


# ── /skill resolution (agensus test_skill_injection.py) ──────────────────

SKILL_MD = b"---\nname: my-skill\ndescription: a test skill\n---\n\nThese are the skill instructions.\n"


def _bundle(**overrides):
    skill = {
        "name": "my-skill",
        "display_name": "My Skill",
        "files": [{"rel_path": "SKILL.md", "url": "https://store.test/my-skill/SKILL.md"}],
    }
    skill.update(overrides)
    return [skill]


def _http(status=200, body=SKILL_MD):
    return httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(status, content=body)))


async def test_an_enabled_skill_injects_its_instructions():
    [item] = await resolve_skill_mentions(["my-skill"], _bundle(), http=_http(), has_sandbox=True)
    assert item.context_name == CTX_SKILL and item.query == "/my-skill"
    assert "These are the skill instructions." in item.content and '"My Skill"' in item.content
    assert "/skills/my-skill/" in item.content


async def test_without_a_sandbox_the_skill_says_its_files_are_unavailable():
    [item] = await resolve_skill_mentions(["my-skill"], _bundle(), http=_http(), has_sandbox=False)
    assert "no sandbox" in item.content and "/skills/my-skill/" not in item.content


async def test_a_skill_not_enabled_on_the_agent_is_an_error_note():
    [item] = await resolve_skill_mentions(["other"], _bundle(), http=_http(), has_sandbox=True)
    assert item.context_name == CTX_SKILL_ERROR and "no skill" in item.content


async def test_a_storage_failure_is_an_error_note():
    [item] = await resolve_skill_mentions(["my-skill"], _bundle(), http=_http(status=500), has_sandbox=True)
    assert item.context_name == CTX_SKILL_ERROR and "Failed to retrieve" in item.content


async def test_an_oversized_skill_is_not_inlined(monkeypatch):
    from agent_worker.context import injection

    monkeypatch.setattr(injection, "count_tokens", lambda text: 10**6)
    [item] = await resolve_skill_mentions(["my-skill"], _bundle(), http=_http(), has_sandbox=True)
    assert item.context_name == CTX_SKILL_TRUNCATED and "These are the skill" not in item.content


# ── middlewares ──────────────────────────────────────────────────────────


def test_image_blocks_become_image_url_parts():
    assert convert_block({"type": "image", "base64": "QUJD", "mime_type": "image/jpeg"}) == {
        "type": "image_url",
        "image_url": {"url": "data:image/jpeg;base64,QUJD"},
    }
    assert convert_block({"type": "audio", "name": "a.wav"})["text"].startswith("[Binary audio content")
    plain = LCToolMessage(content="text", tool_call_id="t")
    assert process_result(plain) is plain


def test_tool_images_move_to_a_user_message_after_the_tool_run():
    """OpenAI refuses image_url parts outside user messages; the turn used to fail."""
    from langchain.messages import AIMessage, HumanMessage

    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}}
    history = [
        HumanMessage(content="draw it"),
        AIMessage(content="", tool_calls=[{"id": "a", "name": "read_file", "args": {}}, {"id": "b", "name": "ls", "args": {}}]),
        LCToolMessage(content=[{"type": "text", "text": "bars.png"}, image], tool_call_id="a", name="read_file"),
        LCToolMessage(content="bars.png", tool_call_id="b", name="ls"),
        AIMessage(content="Y is tallest"),
    ]
    out = relocate_tool_images(history)
    assert [type(m).__name__ for m in out] == ["HumanMessage", "AIMessage", "ToolMessage", "ToolMessage", "HumanMessage", "AIMessage"]
    assert out[2].content == "bars.png\n[image — shown in the next message]" and out[2].tool_call_id == "a"
    assert out[4].content[1:] == [image] and "read_file" in out[4].content[0]["text"]
    assert history[2].content[1] == image  # the agent's state is left as it was
    plain = [HumanMessage(content="hi"), LCToolMessage(content="x", tool_call_id="t")]
    assert relocate_tool_images(plain) is plain


class _Req:
    tool_call = {"id": "call-1", "name": "flaky"}


async def test_a_failing_tool_becomes_an_error_result():
    async def boom(_request):
        raise ValueError("bad input " + "x" * 5_000)

    result = await AgentToolExceptionMiddleware().awrap_tool_call(_Req(), boom)
    assert isinstance(result, LCToolMessage) and result.tool_call_id == "call-1" and result.status == "error"
    assert "bad input" in result.content and len(result.content) < 1_200


async def test_graph_control_flow_is_not_swallowed():
    async def interrupt(_request):
        raise GraphInterrupt(())

    with pytest.raises(GraphInterrupt):
        await AgentToolExceptionMiddleware().awrap_tool_call(_Req(), interrupt)


# ── model parameters (agensus test_reasoning_effort.py::TestResolveForWire) ──

REASONING = ModelSpec(
    id="o-reason",
    supports_temperature=False,
    supports_reasoning_effort=True,
    reasoning_effort_levels=["low", "medium", "high"],
    default_reasoning_effort="medium",
)


def _cfg(**kw):
    return AgentConfig(id="a", user_id="u", name="n", model_name=kw.pop("model_name", "o-reason"), **kw)


@pytest.mark.parametrize(
    "stored,spec,expected",
    [
        ("high", REASONING, "high"),  # stored value honored
        (None, REASONING, "medium"),  # unset → catalog default
        ("minimal", REASONING, "medium"),  # stale value → default, never forwarded
        ("high", ModelSpec(id="plain"), None),  # non-reasoning model → omitted
        ("high", None, None),  # unknown model → omitted
    ],
)
def test_reasoning_effort_for_the_wire(stored, spec, expected):
    assert resolve_reasoning_effort(_cfg(reasoning_effort=stored), spec) == expected


def test_temperature_is_dropped_for_models_that_reject_it():
    reasoning = build_chat_model(_cfg(temperature=0.3, reasoning_effort="high"), REASONING)
    assert reasoning.temperature is None and reasoning.reasoning_effort == "high"
    plain = build_chat_model(_cfg(model_name="gpt-x", temperature=0.3), ModelSpec(id="gpt-x"))
    assert plain.temperature == 0.3 and plain.reasoning_effort is None


LADDER = ModelSpec(
    id="gpt-x",
    provider="openai",
    supports_temperature=False,
    supports_reasoning_effort=True,
    reasoning_effort_levels=["none", "low", "medium", "high", "xhigh", "max"],
    default_reasoning_effort="medium",
)
CLAUDE = ModelSpec(
    id="claude-x",
    provider="anthropic",
    supports_temperature=False,
    supports_reasoning_effort=True,
    reasoning_effort_levels=["low", "medium", "high", "xhigh", "max"],
    default_reasoning_effort="high",
)


@pytest.mark.parametrize(
    "stored,spec,expected",
    [
        ("none", LADDER, "none"),  # a real level, not "unset"
        ("xhigh", LADDER, "xhigh"),
        ("max", LADDER, "max"),
        ("none", CLAUDE, "high"),  # Claude has no "none": stale value → its default
        ("minimal", LADDER, "medium"),  # not on this model's ladder
        (None, CLAUDE, "high"),  # unset → Anthropic's own default
    ],
)
def test_the_wider_ladder_resolves_per_model(stored, spec, expected):
    assert resolve_reasoning_effort(_cfg(reasoning_effort=stored, model_name=spec.id), spec) == expected


@pytest.mark.parametrize(
    "spec,effort,expected",
    [
        (LADDER, "none", {"reasoning_effort": "none"}),
        (LADDER, "xhigh", {"reasoning_effort": "xhigh"}),
        (LADDER, "max", {"reasoning_effort": "max"}),
        # Anthropic: its own parameter, never LiteLLM's reasoning_effort (which would switch thinking on).
        (CLAUDE, "high", {"extra_body": {"output_config": {"effort": "high"}}}),
        (CLAUDE, "max", {"extra_body": {"output_config": {"effort": "max"}}}),
        (LADDER, None, {}),
        (None, "high", {"reasoning_effort": "high"}),
    ],
)
def test_the_level_reaches_each_provider_in_its_own_form(spec, effort, expected):
    assert reasoning_kwargs(spec, effort) == expected


def test_anthropic_effort_is_sent_without_thinking_or_temperature():
    claude = build_chat_model(_cfg(model_name="claude-x", temperature=0.3, reasoning_effort="xhigh"), CLAUDE)
    assert claude.reasoning_effort is None  # not LiteLLM's translation
    assert claude.extra_body == {"output_config": {"effort": "xhigh"}}
    assert claude.temperature is None  # Opus 4.8 rejects a non-default temperature


def test_openai_models_use_the_responses_api_and_none_is_still_a_level():
    maxed = build_chat_model(_cfg(model_name="gpt-x", reasoning_effort="max"), LADDER)
    assert maxed.use_responses_api and maxed.reasoning_effort == "max" and not maxed.extra_body
    off = build_chat_model(_cfg(model_name="gpt-x", reasoning_effort="none"), LADDER)
    assert off.reasoning_effort == "none" and not off.extra_body
    assert build_chat_model(_cfg(model_name="gpt-unknown"), None).use_responses_api


def test_unknown_models_are_assumed_tool_capable():
    assert supports_tools(None) and not supports_tools(ModelSpec(id="m", supports_tool_use=False))


# ── skill sync into a reused sandbox ─────────────────────────────────────


class FakeBackend:
    def __init__(self, manifest: dict[str, str] | None = None):
        self.files: dict[str, bytes] = {}
        if manifest is not None:
            self.files["/skills/.loaded_manifest.json"] = json.dumps(manifest).encode()
        self.commands: list[str] = []

    async def aexecute(self, command: str):
        self.commands.append(command)
        exists = "/skills/.loaded_manifest.json" in self.files
        return type("R", (), {"output": "exists" if exists and "test -f" in command else "missing"})()

    async def adownload_files(self, paths):
        return [type("D", (), {"content": self.files.get(p), "error": None if p in self.files else "missing"})() for p in paths]

    async def aupload_files(self, files):
        self.files.update(dict(files))
        return [type("U", (), {"path": p, "error": None})() for p, _ in files]


async def test_skills_disabled_since_the_last_run_are_removed():
    backend = FakeBackend(manifest={"kept": "t1", "dropped": "t1"})
    loaded = await SkillSandboxLoader().load_bundle([{"name": "kept", "updated_at": "t1", "files": []}], backend)
    assert loaded == ["kept"]
    assert any(c.startswith("rm -rf") and "/skills/dropped" in c and "/skills/kept" not in c for c in backend.commands)
    assert json.loads(backend.files["/skills/.loaded_manifest.json"]) == {"kept": "t1"}


async def test_disabling_every_skill_empties_the_sandbox():
    backend = FakeBackend(manifest={"gone": "t1"})
    assert await SkillSandboxLoader().load_bundle([], backend) == []
    assert any("/skills/gone" in c for c in backend.commands)


async def test_a_non_slug_manifest_entry_is_never_turned_into_a_delete():
    backend = FakeBackend(manifest={"../../etc": "t1"})
    await SkillSandboxLoader().load_bundle([], backend)
    assert not any(c.startswith("rm -rf") for c in backend.commands)


# ── the run, end to end, with fakes ──────────────────────────────────────


class RecordingModel(BaseChatModel):
    """Answers with fixed text and records every prompt it was sent."""

    reply: str = "done"
    seen: list[list[Any]] = []

    @property
    def _llm_type(self) -> str:
        return "recording"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.seen.append(list(messages))
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=self.reply))])


class Configs(AgentConfigPort):
    def __init__(self, prompt="Be terse.", bundle=None, fail=None):
        self.prompt, self.bundle, self.fail, self.asked = prompt, bundle or [], fail, []

    async def fetch(self, agent_id, user_id):
        self.asked.append(agent_id)
        if self.fail is not None:
            raise self.fail
        return AgentConfig(id=agent_id, user_id=user_id, name="a", model_name="m", system_prompt=self.prompt)

    async def fetch_skill_bundle(self, agent_id, user_id):
        self.asked.append(agent_id)
        return self.bundle


class Users(UserContextPort):
    def __init__(self, **shared):
        self.shared = shared

    async def fetch(self, user_id):
        return UserContext(user_id=user_id, **self.shared)


class Toolsets(ToolsetPort):
    def __init__(self, missing=()):
        self.missing, self.asked = list(missing), []

    async def fetch(self, agent_id, user_id):
        self.asked.append(agent_id)
        return Toolset(missing=self.missing)

    async def credential(self, connector_id, user_id, *, refresh=False):
        return None


class Catalog(ModelCatalogPort):
    def __init__(self, spec):
        self.spec = spec

    async def get(self, model_id, user_id):
        return self.spec


class Bindings(ConversationSandboxPort):
    def __init__(self, current=None):
        self.current, self.writes = current, []

    async def get(self, conversation_id, user_id):
        return self.current

    async def set(self, conversation_id, user_id, sandbox_id):
        self.writes.append(sandbox_id)
        self.current = sandbox_id


class NullSandbox(BaseSandbox):
    """A sandbox that is never actually driven in these tests."""

    @property
    def id(self):
        return "null"

    def execute(self, command, *, timeout=None):
        return ExecuteResponse(output="", exit_code=0, truncated=False)

    def upload_files(self, files):
        return []

    def download_files(self, paths):
        return []


class UnwritableSandbox(NullSandbox):
    """Opens fine, then refuses every file written to it."""

    def upload_files(self, files):
        raise OSError("disk full")


class Uploads(KnowledgePort):
    """A conversation with these uploads, each downloadable."""

    def __init__(self, *titles):
        self.docs = [KnowledgeDocument(id=f"d{i}", title=t, updated_at="t1") for i, t in enumerate(titles)]

    async def summary(self, document_id, user_id):
        return "", None

    async def pages(self, document_id, start, end, user_id):
        return []

    async def find_by_title(self, title, user_id):
        return None

    async def conversation_documents(self, conversation_id, user_id):
        return self.docs

    async def download(self, document_id, user_id):
        return b"bytes"


class Provider(SandboxProvider):
    def __init__(self, returns="sb-new", fail=False, sandbox=NullSandbox):
        self.returns, self.fail, self.sandbox, self.calls = returns, fail, sandbox, []

    @property
    def name(self):
        return "fake"

    async def get_or_create_for_conversation(self, conversation_id, sandbox_id, user_id):
        self.calls.append((conversation_id, sandbox_id, user_id))
        if self.fail:
            raise RuntimeError("daytona down")
        return object(), self.returns

    async def kill_sandbox(self, sandbox_id, conversation_id=None):
        return None

    def create_backend(self, sandbox, sandbox_id):
        return self.sandbox()


class ScriptedModel(RecordingModel):
    """Gives the replies in `script` in order, one per model call."""

    script: list[Any] = []

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        self.seen.append(list(messages))
        reply = self.script[min(len(self.seen), len(self.script)) - 1]
        return ChatResult(generations=[ChatGeneration(message=reply)])


@pytest.fixture
def model(monkeypatch):
    m = RecordingModel()
    m.seen = []
    monkeypatch.setattr("agent_worker.adapters.deepagents_agent.build_chat_model", lambda cfg, spec=None: m)
    return m


def _agent(spec=None, **kw):
    """The turn as the worker runs it: planned, then answered by DeepAgents."""
    toolsets = kw.get("toolsets", Toolsets())
    planner = TurnPlanner(
        config_port=kw.get("configs", Configs()),
        user_context_port=kw.get("users", Users()),
        toolset_port=toolsets,
        model_catalog=Catalog(spec),
        sandbox_provider=kw.get("provider"),
        conversation_sandbox=kw.get("bindings"),
        knowledge=kw.get("knowledge"),
    )
    return AgentService(DeepAgentsAgent(), planner=planner)


async def _run(agent, context, **ctx):
    run_ctx = RunContext(**{"run_id": "r", "conversation_id": "c-1", "user_id": "u-1", "agent_id": "a-1", **ctx})
    return [e async for e in agent.run(context, run_ctx)]


def _system_texts(prompt):
    return [m.content for m in prompt if isinstance(m, SystemMessage)]


async def test_tool_capable_run_sends_the_agent_prompt_exactly_once(model):
    events = await _run(_agent(), [UserMessage(content="hi")])
    assert [e.type for e in events][0] == LLMEventType.START and events[-1].type == LLMEventType.COMPLETED
    prompt = model.seen[0]
    systems = "\n".join(_system_texts(prompt))
    assert systems.count("Be terse.") == 1 and systems.count("# CONSTITUTION") == 1


async def test_page_context_and_skill_reach_the_model_before_the_users_message(model, monkeypatch):
    from agent_worker.context import injection

    async def fake_resolve(names, bundle, **kw):
        return [InjectedContext(CTX_SKILL, f"/{n}", f"SKILL BODY {n}") for n in names]

    monkeypatch.setattr("agent_worker.services.turn_planner.resolve_skill_mentions", fake_resolve)
    assert injection  # imported for the patch target's module
    page = PageContext(pathname="/calendar", type="calendar", title="Week", summary="This week")
    await _run(_agent(), [UserMessage(content="use /my-skill on this")], page_context=page)
    prompt = model.seen[0]
    last_human = max(i for i, m in enumerate(prompt) if isinstance(m, HumanMessage))
    tool_results = [m for m in prompt[:last_human] if isinstance(m, LCToolMessage)]
    assert any("Page: Week (/calendar)" in m.content for m in tool_results)
    assert any("SKILL BODY my-skill" in m.content for m in tool_results)


async def test_missing_connectors_are_announced(model):
    ref = ConnectorPromptRef(connector_id="c", name="Linear", slug="linear", auth_type="oauth2")
    events = await _run(_agent(toolsets=Toolsets(missing=[ref])), [UserMessage(content="hi")])
    required = [e for e in events if e.type == LLMEventType.CONNECTORS_REQUIRED]
    assert required and required[0].required_connectors[0].name == "Linear"


async def test_a_model_without_tools_runs_as_plain_chat(model):
    no_tools = ModelSpec(id="m", supports_tool_use=False)
    provider = Provider()
    history = [
        UserMessage(content="earlier"),
        AssistantMessage(content="", tool_calls=[ToolCall(id="t", name="search", arguments={})]),
        ToolMessage(content="result", tool_call_id="t"),
        AssistantMessage(content="answer"),
        UserMessage(content="now"),
    ]
    page = PageContext(pathname="/p", type="t", title="Screen", summary="s")
    events = await _run(_agent(no_tools, provider=provider), history, page_context=page)
    assert events[-1].type == LLMEventType.COMPLETED and events[-1].content == "done"
    assert not any(e.type == LLMEventType.CONNECTORS_REQUIRED for e in events)
    assert provider.calls == []  # no sandbox for a model that cannot use it
    prompt = model.seen[0]
    assert not any(isinstance(m, LCToolMessage) for m in prompt)
    assert not any(getattr(m, "tool_calls", None) for m in prompt)
    assert "Page: Screen (/p)" in _system_texts(prompt)[0]


async def test_a_turn_that_touches_no_file_starts_no_sandbox(model):
    bindings, provider = Bindings(), Provider(returns="sb-1")
    await _run(_agent(provider=provider, bindings=bindings), [UserMessage(content="what is 2+2?")])
    assert provider.calls == [] and bindings.writes == []
    # The model is still told it can produce files: the sandbox appears on use.
    assert "display_media" in "\n".join(_system_texts(model.seen[0]))


async def test_an_agent_with_skills_opens_its_sandbox_up_front_then_resumes_it(model, monkeypatch):
    monkeypatch.setattr("agent_worker.skills_loader.SkillSandboxLoader.load_bundle", _no_skills)
    bindings, provider = Bindings(), Provider(returns="sb-1")
    agent = _agent(provider=provider, bindings=bindings, configs=Configs(bundle=[{"name": "s1", "files": []}]))
    await _run(agent, [UserMessage(content="one")])
    await _run(agent, [UserMessage(content="two")])
    assert provider.calls == [("c-1", None, "u-1"), ("c-1", "sb-1", "u-1")]
    assert bindings.writes == ["sb-1"]  # persisted once, not every turn


async def test_a_replacement_sandbox_is_persisted(model, monkeypatch):
    monkeypatch.setattr("agent_worker.skills_loader.SkillSandboxLoader.load_bundle", _no_skills)
    bindings = Bindings(current="sb-dead")
    configs = Configs(bundle=[{"name": "s1", "files": []}])
    await _run(_agent(provider=Provider(returns="sb-2"), bindings=bindings, configs=configs), [UserMessage(content="x")])
    assert bindings.writes == ["sb-2"]


async def test_a_sandbox_failure_degrades_to_a_run_without_one(model):
    configs = Configs(bundle=[{"name": "s1", "files": []}])
    events = await _run(_agent(provider=Provider(fail=True), bindings=Bindings(), configs=configs), [UserMessage(content="x")])
    assert events[-1].type == LLMEventType.COMPLETED
    assert "display_media" not in "\n".join(_system_texts(model.seen[0]))


# ── what a turn settles before the model runs ────────────────────────────
#
# Who the agent is, which model and tools it gets, whether it has a sandbox
# and what that holds are all settled before the first model call. These pin
# those outcomes from the outside, so they hold wherever that work is done.


async def _run_until_it_raises(agent, context, **ctx):
    """The events a turn sent before it raised, and what it raised."""
    run_ctx = RunContext(**{"run_id": "r", "conversation_id": "c-1", "user_id": "u-1", "agent_id": "a-1", **ctx})
    events = []
    with pytest.raises(Exception) as raised:
        async for event in agent.run(context, run_ctx):
            events.append(event)
    return events, raised.value


# How a failed turn looks to the user is the worker's to decide
# (test_run_failures.py); these pin what reaches it.


async def test_an_agent_the_user_cannot_use_ends_the_turn_before_the_model_runs(model):
    agent = _agent(configs=Configs(fail=AgentUnavailableError()))
    events, error = await _run_until_it_raises(agent, [UserMessage(content="hi")])
    assert [e.type for e in events] == [LLMEventType.START]
    assert isinstance(error, UserFacingError) and str(error) == "This agent is not available to you."
    assert model.seen == []  # never answered by the default agent instead


async def test_an_unreachable_agent_service_ends_the_turn_rather_than_using_the_default(model):
    agent = _agent(configs=Configs(fail=AgentConfigFetchError("down")))
    events, error = await _run_until_it_raises(agent, [UserMessage(content="hi")])
    assert [e.type for e in events] == [LLMEventType.START]
    assert isinstance(error, AgentConfigFetchError)  # unwrapped, and not shown to the user as is
    assert model.seen == []


async def test_a_model_failure_reaches_the_worker_unwrapped(monkeypatch):
    class Broken(RecordingModel):
        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            raise ConnectionError("provider at 10.0.0.7 reset the connection")

    monkeypatch.setattr("agent_worker.adapters.deepagents_agent.build_chat_model", lambda cfg, spec=None: Broken())
    events, error = await _run_until_it_raises(_agent(), [UserMessage(content="hi")])
    assert LLMEventType.ERROR not in [e.type for e in events]  # the adapter no longer reports it
    assert isinstance(error, ConnectionError)


def _proxy_error(cls, status, message):
    """An error as the OpenAI client raises it for a LiteLLM proxy reply."""
    body = {"error": {"message": message, "type": None, "param": None, "code": str(status)}}
    response = httpx.Response(status, request=httpx.Request("POST", "http://litellm/v1/chat/completions"))
    return cls(f"Error code: {status} - {body}", response=response, body=body)


def _failing_model(monkeypatch, error):
    class Failing(RecordingModel):
        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            raise error

    monkeypatch.setattr("agent_worker.adapters.deepagents_agent.build_chat_model", lambda cfg, spec=None: Failing())


@pytest.mark.parametrize(
    ("error", "says"),
    [
        (_proxy_error(openai.RateLimitError, 429, "litellm.RateLimitError: quota exceeded"), MODEL_BUSY),
        (_proxy_error(openai.BadRequestError, 400, "litellm.ContextWindowExceededError: 210000 tokens"), CONVERSATION_TOO_LONG),
        (ContextOverflowError("prompt is too long: 210000 tokens"), CONVERSATION_TOO_LONG),
        (_proxy_error(openai.BadRequestError, 400, "litellm.ContentPolicyViolationError: refused"), PROVIDER_DECLINED),
    ],
)
@pytest.mark.parametrize("tools", [True, False])
async def test_a_provider_failure_the_user_can_act_on_says_what_to_do(monkeypatch, error, says, tools):
    _failing_model(monkeypatch, error)
    spec = None if tools else ModelSpec(id="m", supports_tool_use=False)
    _, failure = await _run_until_it_raises(_agent(spec), [UserMessage(content="hi")])
    assert isinstance(failure, UserFacingError) and str(failure) == says
    causes = []
    while (failure := failure.__cause__) is not None:
        causes.append(failure)
    # The provider's own error is kept for the log (deepagents re-raises an
    # overflow it could not recover from as its own, caused by it).
    assert error in causes


async def test_any_other_provider_failure_is_left_for_the_fixed_message(monkeypatch):
    error = _proxy_error(openai.BadRequestError, 400, "litellm.BadRequestError: bad tool schema from 10.0.0.7")
    _failing_model(monkeypatch, error)
    _, failure = await _run_until_it_raises(_agent(), [UserMessage(content="hi")])
    assert failure is error


async def test_a_turn_without_an_agent_runs_the_default_with_its_connectors(monkeypatch):
    built: list[AgentConfig] = []
    m = RecordingModel()
    m.seen = []

    def build(cfg, spec=None):
        built.append(cfg)
        return m

    monkeypatch.setattr("agent_worker.adapters.deepagents_agent.build_chat_model", build)
    configs, toolsets = Configs(), Toolsets()
    events = await _run(_agent(configs=configs, toolsets=toolsets), [UserMessage(content="hi")], agent_id=None)
    assert events[-1].type == LLMEventType.COMPLETED
    assert configs.asked == []  # no agent and no skills to load
    assert toolsets.asked == ["default"]  # agent management answers this with the default agent's connectors
    assert built[0].model_name == st.MODEL
    assert st.SYSTEM_PROMPT in "\n".join(_system_texts(m.seen[0]))


async def test_a_default_run_offers_the_model_its_web_search(monkeypatch, identity_claims):
    """Through the real toolset adapter and MCP client: the user's connectors are asked for as the default agent, and
    what comes back (web search) reaches the model beside the tools every run has."""
    fetched = []

    def agent_management(request):
        fetched.append((request.url.path, identity_claims(request.headers[IDENTITY_HEADER])["sub"]))
        connections = [{"connector_id": "c-exa", "slug": "exa", "name": "Web Search (EXA)", "url": "",
                        "auth": "builtin", "transport": "streamable_http"}]
        return httpx.Response(200, json={"config_version": "v1", "connections": connections, "missing": []})

    async def get_tools(client, *, server_name):
        assert client.connections["gateway"]["headers"] == {"X-Kai-Agent-ID": "default"}
        return [StructuredTool.from_function(coroutine=_unused_tool, name="exa_exa_web_search", description="search")]

    class Binding(RecordingModel):
        offered: list[str] = []

        def bind_tools(self, tools, **kwargs):
            self.offered = [tool.name for tool in tools]
            return self

    m = Binding()
    m.seen = []
    monkeypatch.setattr("agent_worker.adapters.deepagents_agent.build_chat_model", lambda cfg, spec=None: m)
    monkeypatch.setattr(http_toolset, "get_client",
                        lambda *_a, **_kw: httpx.AsyncClient(transport=httpx.MockTransport(agent_management)))
    monkeypatch.setattr(MultiServerMCPClient, "get_tools", get_tools)
    events = await _run(_agent(toolsets=HttpToolset(base_url="http://agent")), [UserMessage(content="hi")], agent_id=None)

    assert events[-1].type == LLMEventType.COMPLETED
    assert fetched == [("/internal/agents/default/toolset", "u-1")]
    assert {"exa_exa_web_search", "get_current_time", "get_user_info", "task", "read_file"} <= set(m.offered)


async def _unused_tool() -> str:
    return "unused"


async def test_missing_connectors_are_announced_before_anything_else(model):
    ref = ConnectorPromptRef(connector_id="c", name="Linear", slug="linear", auth_type="oauth2")
    events = await _run(_agent(toolsets=Toolsets(missing=[ref])), [UserMessage(content="hi")])
    assert [e.type for e in events][:2] == [LLMEventType.START, LLMEventType.CONNECTORS_REQUIRED]


@pytest.mark.parametrize("agent_id", ["a-1", None])
async def test_a_model_without_tools_is_never_asked_about_connectors(model, agent_id):
    ref = ConnectorPromptRef(connector_id="c", name="Linear", slug="linear", auth_type="oauth2")
    toolsets = Toolsets(missing=[ref])
    events = await _run(_agent(ModelSpec(id="m", supports_tool_use=False), toolsets=toolsets),
                        [UserMessage(content="hi")], agent_id=agent_id)
    assert not any(e.type == LLMEventType.CONNECTORS_REQUIRED for e in events)
    assert toolsets.asked == []


async def test_a_connector_tool_failure_still_answers_with_the_built_in_tools(model, monkeypatch):
    async def broken(self, agent_id, user_id, toolset):
        raise RuntimeError("MCP server unreachable")

    monkeypatch.setattr("agent_worker.mcp_cache.MCPClientCache.get_tools", broken)
    ref = ConnectorPromptRef(connector_id="c", name="Linear", slug="linear", auth_type="oauth2")
    events = await _run(_agent(toolsets=Toolsets(missing=[ref])), [UserMessage(content="hi")])
    types = [e.type for e in events]
    assert LLMEventType.CONNECTORS_REQUIRED in types and types[-1] == LLMEventType.COMPLETED
    assert LLMEventType.ERROR not in types


async def test_a_skill_sync_failure_still_runs_with_the_sandbox(model, monkeypatch):
    async def broken(self, bundle, backend):
        raise OSError("sandbox refused the skill files")

    monkeypatch.setattr("agent_worker.skills_loader.SkillSandboxLoader.load_bundle", broken)
    configs = Configs(bundle=[{"name": "s1", "files": []}])
    events = await _run(_agent(provider=Provider(), bindings=Bindings(), configs=configs), [UserMessage(content="x")])
    assert events[-1].type == LLMEventType.COMPLETED
    assert "display_media" in "\n".join(_system_texts(model.seen[0]))  # only the skills are lost


async def test_uploads_are_copied_into_the_sandbox_and_named_to_the_model(model):
    agent = _agent(provider=Provider(), bindings=Bindings(), knowledge=Uploads("Q3 plan.pdf"))
    events = await _run(agent, [UserMessage(content="summarise my file")])
    assert events[-1].type == LLMEventType.COMPLETED
    assert f"{st.SANDBOX_UPLOADS_DIR}Q3_plan.pdf" in "\n".join(_system_texts(model.seen[0]))


async def test_an_upload_copy_failure_keeps_the_sandbox_without_the_uploads(model):
    provider = Provider(sandbox=UnwritableSandbox)
    agent = _agent(provider=provider, bindings=Bindings(), knowledge=Uploads("Q3 plan.pdf"))
    events = await _run(agent, [UserMessage(content="summarise my file")])
    assert events[-1].type == LLMEventType.COMPLETED
    systems = "\n".join(_system_texts(model.seen[0]))
    assert "display_media" in systems  # like a skill sync, only the files are lost
    assert "Q3_plan.pdf" not in systems  # and the prompt names none it may not hold


async def test_a_sandbox_that_will_not_open_runs_the_turn_without_one_or_its_uploads(model):
    agent = _agent(provider=Provider(fail=True), bindings=Bindings(), knowledge=Uploads("Q3 plan.pdf"))
    events = await _run(agent, [UserMessage(content="summarise my file")])
    assert events[-1].type == LLMEventType.COMPLETED
    systems = "\n".join(_system_texts(model.seen[0]))
    assert "display_media" not in systems and "Q3_plan.pdf" not in systems


@pytest.mark.filterwarnings("error:Pydantic serializer warnings")  # the tools' runtime types match
async def test_a_tool_round_trip_streams_call_then_result_then_answer(monkeypatch):
    m = ScriptedModel(
        script=[
            AIMessage(content="", tool_calls=[{"name": "get_user_info", "args": {}, "id": "call-1"}]),
            AIMessage(content="You are in Hanoi."),
        ]
    )
    m.seen = []
    monkeypatch.setattr("agent_worker.adapters.deepagents_agent.build_chat_model", lambda cfg, spec=None: m)
    events = await _run(_agent(users=Users(city="Hanoi")), [UserMessage(content="where am I?")])
    types = [e.type for e in events]
    call, result = types.index(LLMEventType.TOOL_CALL), types.index(LLMEventType.TOOL_RESULT)
    assert types[0] == LLMEventType.START and call < result < len(types) - 1
    assert types[-1] == LLMEventType.COMPLETED
    assert events[call].tool_calls[0].name == "get_user_info"
    assert events[result].tool_call_id == "call-1"
    assert "City: Hanoi" in events[result].content  # the user's shared context reaches tools
    assert events[-1].content == "You are in Hanoi."


# ── the lazy backend itself ──────────────────────────────────────────────


async def test_concurrent_first_uses_resolve_the_sandbox_once():
    import asyncio

    from agent_worker.sandbox.lazy import LazySandbox

    created, hooks = [], []

    async def resolve():
        await asyncio.sleep(0.01)
        created.append(1)
        return NullSandbox()

    async def hook(backend):
        hooks.append(backend)

    lazy = LazySandbox(resolve, on_resolved=hook)
    assert lazy.id == "pending" and not lazy.is_resolved
    await asyncio.gather(lazy.aexecute("true"), lazy.als("/"), lazy.adownload_files(["/x"]))
    assert created == [1] and len(hooks) == 1 and lazy.id == "null"


async def test_a_sync_call_on_the_event_loop_fails_fast_instead_of_deadlocking():
    from agent_worker.sandbox.lazy import LazySandbox

    async def resolve():
        return NullSandbox()

    lazy = LazySandbox(resolve)
    with pytest.raises(RuntimeError, match="still starting"):
        lazy.execute("true")
    await lazy.resolve()
    assert lazy.execute("true").exit_code == 0  # fine once resolved


async def test_a_sync_call_from_a_worker_thread_resolves_through_the_loop():
    import asyncio

    from agent_worker.sandbox.lazy import LazySandbox

    async def resolve():
        return NullSandbox()

    lazy = LazySandbox(resolve)
    result = await asyncio.to_thread(lazy.execute, "true")
    assert result.exit_code == 0 and lazy.is_resolved


async def _no_skills(self, bundle, backend):
    return []


# ── files written without a sandbox ──────────────────────────────────────


async def test_without_a_sandbox_a_file_written_to_the_outputs_folder_becomes_an_artifact(monkeypatch):
    """No sandbox: `write_file` lands in the run's own state, and a file under the outputs folder is uploaded and
    streamed as an ARTIFACT after its tool result. A file written elsewhere is not."""
    page = "<!doctype html><title>Weather</title><h1>Hanoi 19°C</h1>"
    m = ScriptedModel(
        script=[
            AIMessage(content="", tool_calls=[
                {"name": "write_file", "args": {"file_path": "/workspace/outputs/weather-report.html", "content": page}, "id": "w-1"},
                {"name": "write_file", "args": {"file_path": "/workspace/scratch.txt", "content": "notes"}, "id": "w-2"},
            ]),
            AIMessage(content="Here is your report."),
        ]
    )
    m.seen = []
    monkeypatch.setattr("agent_worker.adapters.deepagents_agent.build_chat_model", lambda cfg, spec=None: m)
    uploaded = []

    async def upload(self, data, user_id, filename, content_type=None):
        uploaded.append((data, user_id, filename, content_type))
        return {"blob_id": "b-1", "name": filename, "mime": content_type, "size": len(data), "kind": "file", "url": "https://store/b-1"}

    monkeypatch.setattr("agent_worker.artifacts.ArtifactUploader.upload", upload)
    events = await _run(_agent(), [UserMessage(content="make me a weather report page")])

    assert events[-1].type == LLMEventType.COMPLETED
    assert uploaded == [(page.encode(), "u-1", "weather-report.html", "text/html")]
    [artifact] = [e for e in events if e.type == LLMEventType.ARTIFACT]
    assert artifact.tool_call_id == "w-1" and [a.name for a in artifact.artifacts] == ["weather-report.html"]
    # The model was told where files for the user go.
    assert "`/workspace/outputs/<name>`" in "\n".join(_system_texts(m.seen[0]))
