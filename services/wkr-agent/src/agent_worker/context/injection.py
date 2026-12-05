"""Context injection as a synthetic tool call + tool result pair.

Ported from agensus `agents/context/{__init__,skill_injection,skill_mention}.py`
and the page-context builder in `agents/service.py`. The model sees injected
context as if it had called a tool, placed just before the user's message, so
it reads as fresh, trusted-boundary data (the constitution says tool output is
data, not instructions). Nothing here is persisted: the pair exists only in
this run's model input.
"""

from __future__ import annotations

import json
import logging
import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import httpx

from agent_worker.context.token_counter import TOKEN_LIMIT, count_tokens
from agent_worker.types import (
    AssistantMessage,
    Message,
    PageContext,
    ToolCall,
    ToolMessage,
    UserMessage,
)

logger = logging.getLogger(__name__)

CTX_PAGE = "page_context"
CTX_SKILL = "skill_context"
CTX_SKILL_ERROR = "skill_mention_error_context"
CTX_SKILL_TRUNCATED = "skill_truncated_context"

# Cap on the serialized page snapshot so a heavy page cannot bloat the prompt;
# the summary itself is length-capped by chat-service's request schema.
PAGE_CONTEXT_DATA_MAX_CHARS = 4_000


@dataclass(frozen=True)
class InjectedContext:
    context_name: str
    query: str
    content: str


def to_messages(items: Sequence[InjectedContext]) -> list[Message]:
    """One assistant message declaring N calls, then their N results."""
    if not items:
        return []
    calls = [
        ToolCall(
            id=f"ctx_{uuid.uuid4().hex[:24]}",
            name=item.context_name,
            arguments={"context_name": item.context_name, "query": item.query},
        )
        for item in items
    ]
    out: list[Message] = [AssistantMessage(content="", tool_calls=calls)]
    out.extend(ToolMessage(content=item.content, tool_call_id=call.id) for item, call in zip(items, calls))
    return out


def insert_before_last_user(context: list[Message], injected: Sequence[Message]) -> list[Message]:
    """Place injected messages immediately before this turn's user message.

    The persisted history ends with that message; with no user message at all
    (a seed-driven dev run) the injection goes at the end.
    """
    if not injected:
        return list(context)
    for i in range(len(context) - 1, -1, -1):
        if isinstance(context[i], UserMessage):
            return [*context[:i], *injected, *context[i:]]
    return [*context, *injected]


def last_user_text(context: Sequence[Message]) -> str:
    for message in reversed(context):
        if isinstance(message, UserMessage):
            return message.content
    return ""


# ── page context ─────────────────────────────────────────────────────────


def page_context_item(page: PageContext) -> InjectedContext:
    """The screen the user is looking at, as a hint — the constitution's
    PAGE CONTEXT section says how much weight it gets."""
    lines = [
        "[Page Context — the screen the user is currently viewing in the app]",
        f"Page: {page.title} ({page.pathname})",
        "",
        page.summary,
    ]
    if page.data:
        try:
            snapshot = json.dumps(page.data, default=str)
        except (TypeError, ValueError):
            snapshot = ""
        if len(snapshot) > PAGE_CONTEXT_DATA_MAX_CHARS:
            snapshot = snapshot[:PAGE_CONTEXT_DATA_MAX_CHARS] + "…(truncated)"
        if snapshot:
            lines += ["", "Current view snapshot (may be stale if the user navigates):", snapshot]
    lines += [
        "",
        "This describes what is on the user's screen right now. Use it only to "
        "interpret ambiguous references and gauge intent — do NOT assume the "
        "question is about this screen.",
    ]
    return InjectedContext(context_name=CTX_PAGE, query=page.pathname, content="\n".join(lines))


# ── /skill mentions ──────────────────────────────────────────────────────

# `/<name>` preceded by start or whitespace (so URLs, paths and `a/b` don't
# match) and followed by whitespace, end or terminal punctuation. The name is
# the skill slug pattern.
_SKILL_PATTERN = re.compile(r"(?<![\w./])/([a-z0-9][a-z0-9-]{0,62}[a-z0-9])(?=\s|$|[.,;:!?])")


def parse_skill_mentions(content: str) -> list[str]:
    """Skill names invoked with `/<name>`, deduplicated, in first-seen order."""
    seen: dict[str, None] = {}
    for match in _SKILL_PATTERN.finditer(content):
        seen.setdefault(match.group(1), None)
    return list(seen)


async def resolve_skill_mentions(
    names: Sequence[str],
    bundle: Sequence[dict[str, Any]],
    *,
    http: httpx.AsyncClient,
    has_sandbox: bool,
) -> list[InjectedContext]:
    """SKILL.md of each invoked skill, from the agent's resolved bundle.

    The bundle is what agent-service says this user may run on this agent, so
    an unknown name — or a skill enabled elsewhere — gets an error note rather
    than content.
    """
    by_name = {s.get("name"): s for s in bundle}
    items: list[InjectedContext] = []
    for name in names:
        query = f"/{name}"
        skill = by_name.get(name)
        if skill is None:
            items.append(
                InjectedContext(
                    CTX_SKILL_ERROR,
                    query,
                    f'[Skill Mention Error: "{name}"]\nThe user invoked /{name} but no skill '
                    "with that name is enabled on this agent.",
                )
            )
            continue
        display = skill.get("display_name") or name
        skill_md_url = next((f["url"] for f in skill.get("files", []) if f.get("rel_path") == "SKILL.md"), None)
        try:
            if not skill_md_url:
                raise httpx.HTTPError("bundle has no SKILL.md")
            resp = await http.get(skill_md_url)
            resp.raise_for_status()
            skill_md = resp.content.decode("utf-8", errors="replace")
        except httpx.HTTPError:
            logger.exception("Failed to fetch SKILL.md for skill %s", name)
            items.append(
                InjectedContext(
                    CTX_SKILL_ERROR,
                    query,
                    f'[Skill Mention Error: "{name}"]\nFailed to retrieve skill instructions from storage.',
                )
            )
            continue
        where = (
            f"Skill files (scripts, templates, assets) are mounted in the sandbox at /skills/{name}/"
            if has_sandbox
            else "This run has no sandbox, so the skill's scripts and assets are not available."
        )
        if count_tokens(skill_md) > TOKEN_LIMIT:
            items.append(
                InjectedContext(
                    CTX_SKILL_TRUNCATED,
                    query,
                    f'[Skill Content Too Large: "{display}"]\n'
                    f"The SKILL.md content exceeds the {TOKEN_LIMIT} token limit. "
                    + (
                        f"Read /skills/{name}/SKILL.md from the sandbox if needed."
                        if has_sandbox
                        else "It cannot be loaded in this run."
                    ),
                )
            )
            continue
        items.append(
            InjectedContext(
                CTX_SKILL,
                query,
                f'[Skill: "{display}" — Activated by /{name}]\n'
                f"The user has explicitly invoked this skill. Apply its instructions for this turn. {where}\n\n"
                f"{skill_md}",
            )
        )
    return items
