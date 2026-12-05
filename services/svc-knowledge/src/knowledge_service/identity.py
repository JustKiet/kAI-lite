"""Authenticate through svc-identity and the platform's signed service contract."""

import base64
import hmac
import json
import time
from dataclasses import dataclass
from urllib.parse import quote

import httpx
from fastapi import HTTPException, Request
from pydantic import AliasChoices, BaseModel, Field
from starlette.datastructures import Headers

IDENTITY_HEADER = "X-Platform-Identity"
_DOMAIN = b"platform-identity.v1."


def _unauthorized(message: str, code: str = "UNAUTHENTICATED") -> HTTPException:
    return HTTPException(401, {"code": code, "message": message}, headers={"WWW-Authenticate": "Bearer"})


def _encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode(raw: str) -> bytes:
    return base64.b64decode(raw + "=" * (-len(raw) % 4), altchars=b"-_", validate=True)


class ServiceIdentity:
    def __init__(self, signing_key: str, service_name: str) -> None:
        self._key = signing_key.encode("utf-8")
        if len(self._key) < 32:
            raise ValueError("INTERNAL_SIGNING_KEY must be at least 32 bytes")
        if not service_name.strip():
            raise ValueError("SERVICE_NAME must be set")
        self._service = service_name

    def _signature(self, body: bytes) -> bytes:
        return hmac.digest(self._key, _DOMAIN + body, "sha256")

    def headers(self, user_id: str | None = None) -> dict[str, str]:
        now = int(time.time())
        body = json.dumps({"svc": self._service, "sub": user_id, "iat": now, "exp": now + 300}).encode()
        return {IDENTITY_HEADER: f"{_encode(body)}.{_encode(self._signature(body))}"}

    def acting_user(self, headers: Headers) -> str:
        values = headers.getlist(IDENTITY_HEADER)
        if len(values) == 1 and len(values[0]) <= 4096:
            try:
                encoded_body, signature = values[0].split(".")
                body = _decode(encoded_body)
                if hmac.compare_digest(_decode(signature), self._signature(body)):
                    claims = json.loads(body)
                    user, service, expires = claims["sub"], claims["svc"], claims["exp"]
                    if (
                        isinstance(user, str) and user.strip()
                        and isinstance(service, str) and service.strip()
                        and type(expires) is int and expires > time.time()
                    ):
                        return user
            except (ValueError, KeyError, TypeError):
                pass
        raise _unauthorized("A valid service identity with an acting user is required")


class GroupMembership(BaseModel):
    group_id: str
    role: str


class PrincipalRecord(BaseModel):
    user_id: str = Field(validation_alias=AliasChoices("user_id", "id"), min_length=1)
    organization_id: str | None
    org_role: str | None
    groups: list[GroupMembership] | None = Field(validation_alias=AliasChoices("groups", "group_memberships"))


@dataclass(frozen=True)
class Principal:
    record: PrincipalRecord
    via_service: bool = False


class Authenticator:
    def __init__(self, identity: ServiceIdentity, base_url: str) -> None:
        self.identity = identity
        self._base_url = base_url.rstrip("/")
        self._client = httpx.AsyncClient(timeout=5.0, trust_env=False)

    async def by_bearer(self, authorization: str) -> PrincipalRecord:
        scheme, separator, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not separator or not token.strip():
            raise _unauthorized("Invalid bearer credentials")
        return await self._lookup("/me", {"Authorization": authorization})

    async def by_user_id(self, user_id: str) -> PrincipalRecord:
        if user_id in ("", ".", ".."):
            raise _unauthorized("User not provisioned. Call POST /me/sync first.", "SYNC_REQUIRED")
        principal = await self._lookup(f"/internal/principals/{quote(user_id, safe='')}", self.identity.headers())
        if principal.user_id != user_id:
            raise HTTPException(503, "Invalid identity response")
        return principal

    async def _lookup(self, path: str, headers: dict[str, str]) -> PrincipalRecord:
        try:
            response = await self._client.get(f"{self._base_url}{path}", headers=headers)
        except httpx.HTTPError as exc:
            raise HTTPException(503, "Identity lookup unavailable") from exc
        if response.status_code == 404:
            raise _unauthorized("User not provisioned. Call POST /me/sync first.", "SYNC_REQUIRED")
        if response.status_code == 401:
            try:
                detail = response.json().get("detail")
            except (AttributeError, ValueError):
                detail = None
            if isinstance(detail, dict) and detail.get("code") == "SYNC_REQUIRED":
                raise _unauthorized("User not provisioned. Call POST /me/sync first.", "SYNC_REQUIRED")
            raise _unauthorized("Invalid or expired token")
        if response.status_code in (403, 410):
            raise HTTPException(403, {
                "code": "ACCOUNT_DEACTIVATED",
                "message": "An organization admin removed this account from the organization.",
            })
        if response.status_code != 200:
            raise HTTPException(503, "Identity lookup unavailable")
        try:
            return PrincipalRecord.model_validate(response.json())
        except ValueError as exc:
            raise HTTPException(503, "Invalid identity response") from exc

    async def aclose(self) -> None:
        await self._client.aclose()


async def current_principal(request: Request) -> Principal:
    auth: Authenticator = request.app.state.authenticator
    authorization = request.headers.getlist("Authorization")
    if authorization:
        if len(authorization) != 1:
            raise _unauthorized("Invalid bearer credentials")
        return Principal(await auth.by_bearer(authorization[0]))
    return Principal(await auth.by_user_id(auth.identity.acting_user(request.headers)), via_service=True)
