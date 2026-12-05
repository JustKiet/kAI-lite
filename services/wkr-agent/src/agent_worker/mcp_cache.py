"""Per-(agent, caller, config) MCP tool cache.

Ported from agensus `agents/mcp_client_cache.py` + `resolver.filter_tools`.
Rebuilding the MCP client and re-running `get_tools()` every message is
wasteful, but the key must be more than the agent id:

* **Caller** — credentials are per user, so two members of a shared agent get
  tool objects bound to different auth flows. Keying by agent alone would
  hand one member another member's connections.
* **Config version** — agent-service's fingerprint of the attached connectors
  and the caller's credential state. An edited connector or rotated secret
  changes the key, so a stale entry is never read again, on any replica —
  no invalidation call to forget.

Bounds: LRU size, a TTL (short for a *degraded* entry, where some server
failed, so a transient outage does not stick), a per-server fetch timeout and
an overall deadline (`MCP_GET_TOOLS_DEADLINE_SECONDS`) so N slow servers
cannot stack up before the first token.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import timedelta
from functools import partial
from typing import Any

import httpx

from agent_worker.config import settings as st
from agent_worker.connector_auth import ConnectorAuth
from agent_worker.identity import acting_for
from agent_worker.ports.toolset import ToolsetPort
from agent_worker.types import Toolset, ToolsetConnection

logger = logging.getLogger(__name__)


@dataclass
class ResolvedTools:
    tools: list[Any]
    # prefixed tool name -> its connector, for "via Linear" in the trace
    owners: dict[str, ToolsetConnection] = field(default_factory=dict)
    cached_at: float = 0.0
    degraded: bool = False


def build_connections(toolset: Toolset, user_id: str, port: ToolsetPort) -> dict[str, dict[str, Any]]:
    """langchain-mcp-adapters connection specs, keyed by slug (= tool prefix).

    No identity or credential is baked in: each connection carries an
    `httpx.Auth` that asks for one per request. In particular there is no
    `X-User-Id` header any more — the previous worker sent the agent owner's
    id to every third-party server.
    """
    connections: dict[str, dict[str, Any]] = {}
    for conn in toolset.connections:
        spec: dict[str, Any] = {"transport": conn.transport, "url": conn.url}
        if conn.transport == "sse":
            spec |= {"timeout": st.MCP_CONNECT_TIMEOUT_SECONDS, "sse_read_timeout": st.MCP_SSE_READ_TIMEOUT_SECONDS}
        else:
            spec |= {
                "timeout": timedelta(seconds=st.MCP_CONNECT_TIMEOUT_SECONDS),
                "sse_read_timeout": timedelta(seconds=st.MCP_SSE_READ_TIMEOUT_SECONDS),
            }
        if conn.auth == "builtin":
            spec["auth"] = acting_for(user_id)
            # The MCP client follows redirects by default. Keep the platform header on the configured endpoint.
            spec["httpx_client_factory"] = partial(httpx.AsyncClient, follow_redirects=False)
        elif conn.auth in ("header", "oauth2"):
            spec["auth"] = ConnectorAuth(port, conn.connector_id, user_id, oauth=conn.auth == "oauth2")
        connections[conn.slug] = spec
    return connections


def filter_tools(tools: list[Any], toolset: Toolset) -> tuple[list[Any], dict[str, ToolsetConnection]]:
    """Apply per-agent allowlists and cap the total tool count.

    Names arrive as `<slug>_<tool>` (adapters' `tool_name_prefix`); slugs
    cannot contain "_", so the first underscore splits them unambiguously.
    """
    by_slug = {c.slug: c for c in toolset.connections}
    kept: list[Any] = []
    owners: dict[str, ToolsetConnection] = {}
    withheld = 0
    for tool in tools:
        name = getattr(tool, "name", "") or ""
        slug, _, bare = name.partition("_")
        conn = by_slug.get(slug)
        allow = conn.enabled_tools if conn else None
        if allow is not None and bare not in allow and name not in allow:
            withheld += 1
            continue
        if conn is not None:
            owners[name] = conn
        kept.append(tool)
    if withheld:
        logger.info("%d MCP tool(s) withheld by per-agent allowlist", withheld)
    cap = st.MCP_MAX_TOOLS_PER_AGENT
    if len(kept) > cap:
        logger.warning("Agent exposes %d MCP tools, over the %d cap; truncating", len(kept), cap)
        kept = kept[:cap]
    return kept, owners


class MCPClientCache:
    def __init__(
        self,
        port: ToolsetPort,
        max_entries: int | None = None,
        ttl_seconds: float | None = None,
        degraded_ttl_seconds: float = 30.0,
    ) -> None:
        self._port = port
        self._entries: OrderedDict[str, ResolvedTools] = OrderedDict()
        self._locks: dict[str, asyncio.Lock] = {}
        self._locks_mutex = asyncio.Lock()
        self._max_entries = max_entries or st.MCP_CACHE_MAX_ENTRIES
        self._ttl = ttl_seconds or st.MCP_CACHE_TTL_SECONDS
        self._degraded_ttl = degraded_ttl_seconds

    @staticmethod
    def build_key(agent_id: str, user_id: str, config_version: str) -> str:
        return f"{agent_id}:{user_id}:{config_version}"

    async def _lock_for(self, key: str) -> asyncio.Lock:
        async with self._locks_mutex:
            lock = self._locks.get(key)
            if lock is None:
                lock = self._locks[key] = asyncio.Lock()
            return lock

    def _fresh(self, key: str) -> ResolvedTools | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        ttl = self._degraded_ttl if entry.degraded else self._ttl
        if ttl > 0 and time.monotonic() - entry.cached_at > ttl:
            self._entries.pop(key, None)
            return None
        self._entries.move_to_end(key)
        return entry

    def _store(self, key: str, entry: ResolvedTools) -> None:
        self._entries[key] = entry
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            evicted, _ = self._entries.popitem(last=False)
            self._locks.pop(evicted, None)

    async def get_tools(self, agent_id: str, user_id: str, toolset: Toolset) -> ResolvedTools:
        if not toolset.connections:
            return ResolvedTools(tools=[])
        key = self.build_key(agent_id, user_id, toolset.config_version)
        entry = self._fresh(key)
        if entry is not None:
            return entry
        async with await self._lock_for(key):
            entry = self._fresh(key)
            if entry is not None:
                return entry
            from langchain_mcp_adapters.client import MultiServerMCPClient

            connections = build_connections(toolset, user_id, self._port)
            client = MultiServerMCPClient(connections, tool_name_prefix=True)
            tools, degraded = await self._load_resilient(client, connections, agent_id)
            kept, owners = filter_tools(tools, toolset)
            entry = ResolvedTools(tools=kept, owners=owners, cached_at=time.monotonic(), degraded=degraded)
            self._store(key, entry)
            return entry

    @staticmethod
    async def _load_resilient(
        client: Any, connections: dict[str, dict[str, Any]], agent_id: str
    ) -> tuple[list[Any], bool]:
        """Every server's tools, bounded per server AND overall."""
        tools: list[Any] = []
        degraded = False
        deadline = time.monotonic() + st.MCP_GET_TOOLS_DEADLINE_SECONDS
        for name in connections:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                logger.warning("MCP overall deadline reached for agent %s; skipping the rest", agent_id)
                return tools, True
            try:
                async with asyncio.timeout(min(st.MCP_TOOLS_FETCH_TIMEOUT_SECONDS, remaining)):
                    tools.extend(await client.get_tools(server_name=name))
            except Exception:  # noqa: BLE001 — one bad server must not sink the run
                degraded = True
                logger.exception("MCP server %r for agent %s failed/timed out; skipping", name, agent_id)
        return tools, degraded
