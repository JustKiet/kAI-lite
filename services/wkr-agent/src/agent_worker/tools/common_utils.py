"""Always-on builtin tools for the agent.

Ported from agensus `agents/tools/common_utils.py`: both tools read the run's
`UserContext` (deepagents `context_schema`), which only carries what the user
consented to share. The runtime's second type argument is the graph state,
which they don't read: it is `Any`, since declaring it `None` made Pydantic
warn on every call that the state (a dict) was not None.
"""

import datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from langchain.tools import ToolRuntime, tool

from agent_worker.user_context import UserContext

_CONSENT_HINT = (
    "The user has not shared this information with the assistant. "
    "If the user asks something that depends on it, you should ask them to "
    "share their preferences in Settings instead of guessing."
)


# The weekday is spelled out, and the coming week's dates listed: models
# resolving "this Saturday" / "next Tuesday" by arithmetic got them wrong
# often enough to book events on the wrong day.
_STAMP = "%A %Y-%m-%d %H:%M:%S"


def _coming_days(now: datetime.datetime) -> str:
    days = (now + datetime.timedelta(days=i) for i in range(1, 8))
    return "Coming days: " + ", ".join(d.strftime("%a %Y-%m-%d") for d in days) + "."


@tool("get_current_time")
async def get_current_time(runtime: ToolRuntime[UserContext, Any]) -> str:
    """
    It's a watch. Tells time. Specifically useful for time related queries.

    Returns the current time in the user's local timezone if they have shared
    it, otherwise UTC with an explanation.

    Always use this tool first before asking the user to provide time-related information as they may have already shared it and it will be reflected in this tool's output.
    If it doesn't contain timezone info (which it will say explicitly if so), then you can ask the user for their timezone or UTC offset in minutes, but only after checking the output of this tool and confirming that it doesn't contain that information.
    """
    ctx = runtime.context
    if ctx is not None and ctx.timezone:
        try:
            now = datetime.datetime.now(ZoneInfo(ctx.timezone))
            # `%Z` is unreliable for IANA zones (Asia/Ho_Chi_Minh formats as
            # "+07"), so spell out the zone name and the numeric offset.
            offset = now.strftime("%z")
            pretty = f"{offset[:3]}:{offset[3:]}" if offset else ""
            return f"{now.strftime(_STAMP)} {ctx.timezone} (UTC{pretty}). {_coming_days(now)}"
        except ZoneInfoNotFoundError:
            pass
    if ctx is not None and ctx.utc_offset_minutes is not None:
        now = datetime.datetime.now(
            datetime.timezone(datetime.timedelta(minutes=ctx.utc_offset_minutes))
        )
        # Include %z so a bare timestamp is never read as UTC.
        return f"{now.strftime(f'{_STAMP} %z')}. {_coming_days(now)}"
    now_utc = datetime.datetime.now(datetime.timezone.utc)
    return f"{now_utc.strftime(_STAMP)} UTC. {_coming_days(now_utc)} {_CONSENT_HINT}"


@tool("get_user_info")
async def get_user_info(runtime: ToolRuntime[UserContext, Any]) -> str:
    """
    Gets user information (location) from the context.

    Useful for queries that require user-specific location information.
    Returns each field only if the user has granted consent for it.
    """
    ctx = runtime.context
    parts = []
    if ctx is not None:
        if ctx.country:
            parts.append(f"Country: {ctx.country}")
        if ctx.region:
            parts.append(f"Region: {ctx.region}")
        if ctx.city:
            parts.append(f"City: {ctx.city}")
    if not parts:
        return f"No location information available. {_CONSENT_HINT}"
    return ", ".join(parts)


COMMON_TOOLS = [get_current_time, get_user_info]
