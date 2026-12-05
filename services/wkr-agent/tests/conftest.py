import base64
import hmac
import json
import os
import time

import pytest

# Outbound calls sign a service identity; tests need a well-formed key.
os.environ["INTERNAL_SIGNING_KEY"] = "t" * 48
os.environ["SERVICE_NAME"] = "wkr-agent"


@pytest.fixture
def identity_claims():
    """Check the wire representation consumed by Go's ServiceIdentity.Verify."""
    def decode(token):
        body, signature = token.split(".")
        assert "=" not in body + signature
        payload = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        mac = hmac.digest(b"t" * 48, b"platform-identity.v1." + payload, "sha256")
        assert signature == base64.urlsafe_b64encode(mac).decode("ascii").rstrip("=")
        claims = json.loads(payload)
        assert claims["svc"] == "wkr-agent"
        assert claims["iat"] <= int(time.time()) < claims["exp"]
        assert claims["exp"] - claims["iat"] == 300
        return claims

    return decode
