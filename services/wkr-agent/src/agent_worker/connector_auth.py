"""httpx auth for MCP connectors, resolved per request.

Ported from agensus `agents/mcp/auth_strategies.py`, re-cut for a worker with
no database: the credential comes from agent-service on demand instead of
being decrypted in-process. `langchain_mcp_adapters` opens a fresh httpx
client per session and per tool call, so this flow runs on every outbound
request — which keeps two agensus properties:

- **Per-caller credentials.** The strategy holds ids, never a secret, so the
  long-lived tool cache is not a credential cache.
- **Mid-conversation refresh.** On a 401 an OAuth token is renewed (by
  agent-service, under its cross-replica lock) and the request retried once,
  instead of the tool call failing.

Fetched headers are reused for a few seconds, so a burst of requests in one
tool call costs one lookup, not one per request.
"""

import time

import httpx

from agent_worker.ports.toolset import ToolsetPort

_REUSE_SECONDS = 20.0


class ConnectorAuth(httpx.Auth):
    def __init__(self, toolset: ToolsetPort, connector_id: str, user_id: str, *, oauth: bool) -> None:
        self._toolset = toolset
        self._connector_id = connector_id
        self._user_id = user_id
        self._oauth = oauth
        self._cached: tuple[str, str] | None = None
        self._cached_at = 0.0

    async def _header(self, *, refresh: bool) -> tuple[str, str] | None:
        if not refresh and self._cached and time.monotonic() - self._cached_at < _REUSE_SECONDS:
            return self._cached
        header = await self._toolset.credential(self._connector_id, self._user_id, refresh=refresh)
        self._cached, self._cached_at = header, time.monotonic()
        return header

    async def async_auth_flow(self, request: httpx.Request):
        header = await self._header(refresh=False)
        if header is not None:
            request.headers[header[0]] = header[1]
        # Without a credential the request goes out unauthenticated: the
        # server's own 401 is a clearer signal than an exception from here.
        response = yield request
        if response.status_code == 401 and self._oauth:
            header = await self._header(refresh=True)
            if header is not None:
                request.headers[header[0]] = header[1]
                yield request
