"""The X-Platform-Identity wire format defined by libs/platform-auth/service.go."""

import base64
import binascii
import hmac
import json
import time

HEADER = "X-Platform-Identity"
DOMAIN = b"platform-identity.v1."


def encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def decode(value: str) -> bytes:
    return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)


class Identity:
    def __init__(self, key: str) -> None:
        self.key = key.encode()
        if len(self.key) < 32:
            raise ValueError("Each MCP gateway signing key must be at least 32 bytes")

    def signature(self, body: bytes) -> bytes:
        return hmac.digest(self.key, DOMAIN + body, "sha256")

    def mint(self, service: str, user: str) -> str:
        now = int(time.time())
        body = json.dumps({"svc": service, "sub": user, "iat": now, "exp": now + 300}).encode()
        return f"{encode(body)}.{encode(self.signature(body))}"

    def verify(self, value: str, service: str) -> str | None:
        if len(value) > 4096:
            return None
        try:
            body64, signature64 = value.split(".")
            body = decode(body64)
            if not hmac.compare_digest(decode(signature64), self.signature(body)):
                return None
            claims = json.loads(body)
            user, expires = claims["sub"], claims["exp"]
            if claims["svc"] == service and isinstance(user, str) and user.strip():
                if type(expires) is int and expires > time.time():
                    return user
        except (ValueError, KeyError, TypeError, binascii.Error):
            pass
        return None
