"""Mint the outbound service identity defined by libs/platform-auth/service.go."""

import base64
import hmac
import json
import time
from functools import lru_cache
from typing import Generator

import httpx

from agent_worker.config import settings as st

IDENTITY_HEADER = "X-Platform-Identity"
_DOMAIN = b"platform-identity.v1."
_TTL_SECONDS = 300


def _encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


class ServiceIdentity:
    def __init__(self, signing_key: str, service_name: str) -> None:
        # Go signs with the literal UTF-8 key, including any whitespace.
        self._key = signing_key.encode("utf-8")
        if len(self._key) < 32:
            raise ValueError("INTERNAL_SIGNING_KEY must be at least 32 bytes")
        if not service_name.strip():
            raise ValueError("SERVICE_NAME must be set")
        self._service = service_name

    def mint(self, user_id: str) -> str:
        if not user_id.strip():
            raise ValueError("a kAI user ID is required for worker requests")
        now = int(time.time())
        claims = {"svc": self._service, "sub": user_id, "iat": now, "exp": now + _TTL_SECONDS}
        payload = json.dumps(claims, separators=(",", ":")).encode("utf-8")
        signature = hmac.digest(self._key, _DOMAIN + payload, "sha256")
        return f"{_encode(payload)}.{_encode(signature)}"


@lru_cache(maxsize=1)
def service_identity() -> ServiceIdentity:
    return ServiceIdentity(st.INTERNAL_SIGNING_KEY, st.SERVICE_NAME)


class ServiceIdentityAuth(httpx.Auth):
    def __init__(self, user_id: str) -> None:
        self._user_id = user_id

    def auth_flow(self, request: httpx.Request) -> Generator[httpx.Request, httpx.Response, None]:
        request.headers[IDENTITY_HEADER] = service_identity().mint(self._user_id)
        yield request


def acting_for(user_id: str) -> ServiceIdentityAuth:
    """httpx `auth=` for a request made on `user_id`'s behalf."""
    return ServiceIdentityAuth(user_id)
