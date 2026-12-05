"""Per-run user context handed to tools (deepagents `context_schema`).

Ported from agensus `agents/context/__init__.py::UserContext`. Personal fields
are None unless the user granted that consent category — identity-service
filters them before they reach the worker, and tools must treat None as "not
shared", never guess.
"""

from dataclasses import dataclass, field


@dataclass
class UserContext:
    user_id: str
    timezone: str | None = None
    utc_offset_minutes: int | None = None
    country: str | None = None
    region: str | None = None
    city: str | None = None
    organization_id: str | None = None
    group_ids: list[str] = field(default_factory=list)
