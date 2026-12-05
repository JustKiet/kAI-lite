"""Process-wide httpx clients.

Constructing an `AsyncClient` per call throws away the connection pool and pays a
fresh TCP (and TLS) handshake every time — at least three times per run, against
services we talk to constantly. These are created lazily and reused, with an
explicit connection cap so a concurrent worker cannot open unbounded sockets.
"""

from __future__ import annotations

import httpx

_DEFAULT_MAX_CONNECTIONS = 64
_DEFAULT_KEEPALIVE = 16

_clients: dict[str, httpx.AsyncClient] = {}


def get_client(
    name: str,
    *,
    timeout: float,
    max_connections: int = _DEFAULT_MAX_CONNECTIONS,
) -> httpx.AsyncClient:
    """Return the named shared client, creating it on first use."""
    client = _clients.get(name)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            timeout=timeout,
            limits=httpx.Limits(
                max_connections=max_connections,
                max_keepalive_connections=_DEFAULT_KEEPALIVE,
            ),
        )
        _clients[name] = client
    return client


async def close_clients() -> None:
    """Close every shared client. Called on worker shutdown."""
    for client in list(_clients.values()):
        if not client.is_closed:
            await client.aclose()
    _clients.clear()
