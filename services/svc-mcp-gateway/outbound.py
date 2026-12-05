"""Constrain each MCP connection to its configured origin and approved network."""

import asyncio
import ipaddress
import socket
from functools import partial

import httpx
from fastmcp import Client
from fastmcp.client.transports import SSETransport, StreamableHttpTransport

BLOCKED = tuple(ipaddress.ip_network(network) for network in (
    "0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "198.18.0.0/15", "240.0.0.0/4",
    "64:ff9b::/96", "64:ff9b:1::/48", "2001::/32", "2002::/16",
))


class OutboundPolicy:
    def __init__(self, trusted_hosts: str) -> None:
        self.trusted_hosts = {host.strip().lower().rstrip(".") for host in trusted_hosts.split(",")}

    def target(self, raw: str) -> tuple[httpx.URL, bool]:
        url = httpx.URL(raw)
        if (len(raw) > 500 or not url.host or url.userinfo or "#" in raw or "%" in url.host
                or url.scheme not in ("http", "https")):
            raise ValueError("Invalid connector URL")
        trusted = url.host.lower().rstrip(".") in self.trusted_hosts
        if not trusted and url.scheme != "https":
            raise ValueError("External connectors require HTTPS")
        return url, trusted

    def client(self, url: str, transport: str, *, auth=None, headers=None, on_response=None) -> Client:
        target, trusted = self.target(url)
        factory = partial(self.http_client, target, trusted, on_response)
        transport_type = SSETransport if transport == "sse" else StreamableHttpTransport
        return Client(transport_type(url, headers=headers, auth=auth, httpx_client_factory=factory),
                      timeout=30, init_timeout=8)

    @staticmethod
    def http_client(target, trusted, on_response, **kwargs):
        kwargs.pop("follow_redirects", None)
        hooks = {"response": [on_response]} if on_response else None
        return httpx.AsyncClient(transport=ConnectorTransport(target, trusted),
                                 trust_env=False, follow_redirects=False, event_hooks=hooks, **kwargs)


class LimitedStream(httpx.AsyncByteStream):
    def __init__(self, stream: httpx.AsyncByteStream) -> None:
        self.stream = stream

    async def __aiter__(self):
        total = 0
        async for chunk in self.stream:
            total += len(chunk)
            if total > 4 << 20:
                raise httpx.ReadError("MCP response exceeded 4 MiB")
            yield chunk

    async def aclose(self) -> None:
        await self.stream.aclose()


def origin(url: httpx.URL) -> tuple[str, str, int]:
    return url.scheme, url.host.lower(), url.port or (443 if url.scheme == "https" else 80)


def public_ip(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_global and not ip.is_multicast and not any(ip in network for network in BLOCKED)


class ConnectorTransport(httpx.AsyncBaseTransport):
    def __init__(self, target: httpx.URL, trusted: bool) -> None:
        self.origin = origin(target)
        self.trusted = trusted
        self.base = httpx.AsyncHTTPTransport(trust_env=False)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if origin(request.url) != self.origin:
            raise httpx.ConnectError("The MCP transport attempted to change origin")
        if self.trusted:
            response = await self.base.handle_async_request(request)
        else:
            response = await self.send_to_public_address(request)
        response.stream = LimitedStream(response.stream)
        return response

    async def send_to_public_address(self, request: httpx.Request) -> httpx.Response:
        # Dial the exact addresses we validated and keep the original Host and TLS server name.
        # A second DNS lookup inside the HTTP transport could resolve to a private address.
        _, host, port = self.origin
        async with asyncio.timeout(3):
            addresses = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
        ips = dict.fromkeys(address[4][0] for address in addresses)
        if not ips or any(not public_ip(ip) for ip in ips):
            raise httpx.ConnectError("MCP host resolves to a non-public address")
        request.extensions["sni_hostname"] = host
        for ip in ips:
            routed = httpx.Request(request.method, request.url.copy_with(host=ip), headers=request.headers,
                                   stream=request.stream, extensions=request.extensions)
            try:
                return await self.base.handle_async_request(routed)
            except (httpx.ConnectError, httpx.ConnectTimeout):
                continue
        raise httpx.ConnectError("Could not connect to MCP host")

    async def aclose(self) -> None:
        await self.base.aclose()
