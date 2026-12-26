#!/usr/bin/env python3
"""Initialize the local Compose environment and desktop login."""

from __future__ import annotations

import base64
import fcntl
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ENV = ROOT / ".env"
LOCAL = ROOT / ".local"
AUTHELIA_IMAGE = "ghcr.io/authelia/authelia:4.39.28"
HOSTNAME = "auth.kai.localhost"
ADMIN_EMAIL = "kaiadmin@kai.localhost"
SIGNIN_PORT = "9000"
ASSIGNMENT = re.compile(r"^\s*(?:export\s+)?([A-Z_][A-Z_0-9]*)\s*=\s*(.*?)\s*$")
PLACEHOLDERS = {"", "__GENERATE__"}

HEX_KEYS = (
    "POSTGRES_PASSWORD", "IDENTITY_DB_PASSWORD", "AGENT_DB_PASSWORD",
    "CONVERSATION_DB_PASSWORD", "KNOWLEDGE_DB_PASSWORD", "CHAT_DB_PASSWORD",
    "CALENDAR_DB_PASSWORD", "INTERNAL_SIGNING_KEY", "AUTHELIA_SESSION_SECRET",
    "AUTHELIA_STORAGE_ENCRYPTION_KEY", "AUTHELIA_IDENTITY_PROVIDERS_OIDC_HMAC_SECRET",
    "NATS_INIT_PASSWORD", "NATS_CHAT_PASSWORD", "NATS_CONVERSATION_PASSWORD",
    "NATS_WORKER_PASSWORD", "NATS_KNOWLEDGE_PASSWORD", "S3_ACCESS_KEY",
    "S3_SECRET_KEY", "MCP_GATEWAY_SIGNING_KEY", "REDIS_PASSWORD",
)
FERNET_KEYS = ("MCP_ENCRYPTION_KEY", "CALENDAR_ENCRYPTION_KEY")
# Settings an earlier local Ollama setup wrote to .env; blanking them restores
# the OpenAI defaults in the Compose files.
RETIRED_LOCAL_MODELS = {
    "COMPOSE_PROFILES": "local-models", "LITELLM_BASE_URL": "http://litellm:4000",
    "WORKER_MODEL": "kai-local-chat", "MODEL_CATALOG_FALLBACK_DEFAULT_ID": "kai-local-chat",
    "TITLE_GEN_MODEL": "kai-local-chat", "SUMMARY_MODEL": "kai-local-chat",
    "MODERATION_JAILBREAK_MODEL": "kai-local-chat", "EMBEDDING_MODEL": "kai-local-embed",
}


def run(command: list[str], *, capture: bool = False) -> str:
    result = subprocess.run(command, capture_output=capture, text=True)
    if result.returncode:
        raise RuntimeError(f"{command[0]} failed while preparing the local environment")
    return result.stdout if capture else ""


def read_private(path: Path) -> str:
    if path.is_symlink():
        raise RuntimeError(f"Expected a local file at {path}")
    if not path.exists():
        return ""
    path.chmod(0o600)
    return path.read_text()


def write_file(path: Path, value: str, mode: int = 0o600) -> None:
    if path.is_symlink():
        raise RuntimeError(f"Expected a local file at {path}")
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            os.fchmod(file.fileno(), mode)
            file.write(value)
            file.flush()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def read_env(text: str) -> dict[str, str]:
    values = {}
    for line in text.splitlines():
        match = ASSIGNMENT.match(line)
        if match:
            key, raw = match.groups()
            if raw.startswith(("'", '"')):
                end = raw.find(raw[0], 1)
                value = raw[1:end] if end != -1 else raw[1:]
            else:
                value = raw.split(" #", 1)[0].strip()
            values[key] = value
    return values


def fill_env(text: str, defaults: dict[str, str]) -> str:
    values = read_env(text)
    missing = {
        key: value for key, value in defaults.items()
        if values.get(key, "") in PLACEHOLDERS and value
    }
    if not missing:
        return text
    lines = text.splitlines()
    for index in range(len(lines) - 1, -1, -1):
        match = ASSIGNMENT.match(lines[index])
        if match and match[1] in missing:
            key = match[1]
            lines[index] = f"{key}={missing.pop(key)}"
    lines.extend(f"{key}={value}" for key, value in missing.items())
    return "\n".join(lines) + "\n"


def setting(values: dict[str, str], key: str, default: str = "") -> str:
    for value in (os.environ.get(key, ""), values.get(key, "")):
        if value not in PLACEHOLDERS:
            return value
    return default


def auth_dir(values: dict[str, str]) -> Path:
    return ROOT / setting(values, "AUTHELIA_CONFIG_DIR", "infra/identity/authelia/local")


def retire_local_models(text: str) -> str:
    values = read_env(text)
    retired = {key for key, value in RETIRED_LOCAL_MODELS.items() if values.get(key) == value}
    if not retired:
        return text
    if "LITELLM_BASE_URL" in retired:
        retired.add("LITELLM_MASTER_KEY")
    lines = text.splitlines()
    for index, line in enumerate(lines):
        match = ASSIGNMENT.match(line)
        if match and match[1] in retired:
            lines[index] = f"{match[1]}="
    return "\n".join(lines) + "\n"


def with_openai_key(text: str) -> str:
    if "OPENAI_API_KEY" in read_env(text):
        return text
    note = "# OpenAI API key for chat, titles, moderation, and document indexing.\nOPENAI_API_KEY=\n"
    return text + ("" if text.endswith("\n") else "\n") + note


def generate_account(name: str, display: str, email: str, groups: list[str]) -> dict:
    output = run([
        "docker", "run", "--rm", "--network", "none", AUTHELIA_IMAGE, "authelia",
        "crypto", "hash", "generate", "argon2", "--random",
        "--random.charset", "alphanumeric", "--random.length", "36",
    ], capture=True)
    password = re.search(r"^Random Password:\s+([A-Za-z0-9]{36})\s*$", output, re.MULTILINE)
    digest = re.search(r"^Digest:\s+(\$argon2id\$\S+)\s*$", output, re.MULTILINE)
    if not password or not digest:
        raise RuntimeError("Authelia did not return a local account and Argon2id digest")
    return {
        "username": name, "display_name": display, "email": email,
        "password": password[1], "argon2id": digest[1], "groups": groups,
    }


def ensure_accounts(values: dict[str, str], directory: Path) -> None:
    users = directory / "users.yml"
    accounts_path = LOCAL / "accounts.json"
    accounts = read_private(accounts_path)
    if users.exists():
        read_private(users)
        return
    if not accounts:
        data = [
            generate_account("kaiadmin", "kAI Local Admin",
                             setting(values, "INITIAL_ORG_ADMIN_EMAIL", ADMIN_EMAIL), ["org_admin"]),
            generate_account("kaimember", "kAI Local Member", "kaimember@kai.localhost", []),
        ]
        write_file(accounts_path, json.dumps(data, indent=2) + "\n")
    else:
        data = json.loads(accounts)
    if data[0]["email"] != setting(values, "INITIAL_ORG_ADMIN_EMAIL", ADMIN_EMAIL):
        raise RuntimeError("The saved local admin account does not match INITIAL_ORG_ADMIN_EMAIL")
    lines = ["users:"]
    for account in data:
        lines.extend([
            f"  {account['username']}:",
            f"    displayname: {json.dumps(account['display_name'])}",
            f"    email: {json.dumps(account['email'])}",
            f"    password: {json.dumps(account['argon2id'])}",
            f"    groups: {json.dumps(account['groups'])}",
        ])
    write_file(users, "\n".join(lines) + "\n")


def ensure_keys(values: dict[str, str], directory: Path) -> None:
    host = setting(values, "AUTHELIA_HOST", HOSTNAME)
    if not re.fullmatch(r"[a-zA-Z0-9.-]+", host):
        raise RuntimeError("AUTHELIA_HOST must be a hostname")
    key = directory / "tls.key"
    cert = directory / "tls.crt"
    ca = directory / "ca.crt"
    oidc = directory / "oidc.key"
    if cert.exists() and not key.exists():
        raise RuntimeError("Restore the Authelia TLS key that belongs to the existing certificate")
    for private in (key, oidc):
        if not read_private(private):
            with tempfile.TemporaryDirectory(dir=directory) as stage:
                temporary = Path(stage) / "key"
                run([
                    "openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:3072",
                    "-out", str(temporary),
                ], capture=True)
                write_file(private, temporary.read_text())
    if not cert.exists():
        with tempfile.TemporaryDirectory(dir=directory) as stage:
            temporary = Path(stage) / "tls.crt"
            run([
                "openssl", "req", "-new", "-x509", "-key", str(key),
                "-sha256", "-days", "365", "-subj", f"/CN={host}",
                "-addext", f"subjectAltName=DNS:{host}",
                "-addext", "basicConstraints=critical,CA:FALSE",
                "-addext", "keyUsage=critical,digitalSignature,keyEncipherment",
                "-addext", "extendedKeyUsage=serverAuth", "-out", str(temporary),
            ], capture=True)
            write_file(cert, temporary.read_text(), 0o644)
    if not ca.exists():
        write_file(ca, cert.read_text(), 0o644)
    cert_public = run(["openssl", "x509", "-in", str(cert), "-noout", "-pubkey"], capture=True)
    key_public = run(["openssl", "pkey", "-in", str(key), "-pubout"], capture=True)
    if cert_public != key_public:
        raise RuntimeError("The Authelia TLS certificate does not match its private key")
    run(["openssl", "verify", "-CAfile", str(ca), "-verify_hostname", host, str(cert)], capture=True)


def ensure_env() -> None:
    LOCAL.mkdir(mode=0o700, exist_ok=True)
    LOCAL.chmod(0o700)
    with (LOCAL / "env.lock").open("a") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        previous = read_private(ENV)
        values = read_env(previous)
        project = setting(values, "COMPOSE_PROJECT_NAME", ROOT.name)
        if not values and run([
            "docker", "volume", "ls", "--filter", f"label=com.docker.compose.project={project}",
            "--format", "{{.Name}}",
        ], capture=True).strip():
            raise RuntimeError("This Compose project already has data volumes. Restore its .env before starting it.")
        defaults = {key: secrets.token_hex(32) for key in HEX_KEYS}
        defaults.update({key: base64.urlsafe_b64encode(secrets.token_bytes(32)).decode() for key in FERNET_KEYS})
        defaults.update(
            AUTHELIA_HOST=HOSTNAME, INITIAL_ORG_ADMIN_EMAIL=ADMIN_EMAIL,
            CALENDAR_SERVICE_URL="http://svc-calendar:8005",
            OAUTH_RETURN_ORIGINS="http://localhost:1420",
        )
        text = previous if previous.strip() else (ROOT / ".env.example").read_text()
        updated = with_openai_key(retire_local_models(fill_env(text, defaults)))
        merged = read_env(updated)
        directory = auth_dir(merged)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        directory.chmod(0o700)
        ensure_keys(merged, directory)
        ensure_accounts(merged, directory)
        if updated != previous:
            write_file(ENV, updated)
    print("Local environment and Authelia material are ready.")
    if (LOCAL / "accounts.json").exists():
        print("Open .local/accounts.json privately to view the generated sign-in credentials.")


def check_openai() -> None:
    if not setting(read_env(read_private(ENV)), "OPENAI_API_KEY"):
        raise RuntimeError("Set OPENAI_API_KEY in .env, then run make up again")


def trust_browser() -> None:
    values = read_env(read_private(ENV))
    cert = auth_dir(values) / "tls.crt"
    # Chromium keeps using the legacy path if that database already exists.
    home = Path.home()
    legacy = home / ".pki/nssdb"
    database = legacy if (legacy / "cert9.db").exists() else home / ".local/share/pki/nssdb"
    database.mkdir(mode=0o700, parents=True, exist_ok=True)
    store = f"sql:{database}"
    if not (database / "cert9.db").exists():
        run(["certutil", "-N", "-d", store, "--empty-password"], capture=True)
    fingerprint = run(["openssl", "x509", "-in", str(cert), "-noout", "-sha256", "-fingerprint"], capture=True)
    nickname = "kAI local Authelia " + fingerprint.strip().partition("=")[2].replace(":", "")[:16]
    run(["certutil", "-A", "-d", store, "-n", nickname, "-t", "P,,", "-i", str(cert)], capture=True)
    print("Trusted the current Authelia server certificate in the user Chromium certificate store.")


def launch_desktop(*, dev: bool = False) -> None:
    values = read_env(read_private(ENV))
    host = setting(values, "AUTHELIA_HOST", HOSTNAME)
    port = setting(values, "AUTHELIA_PORT", SIGNIN_PORT)
    app = ROOT / "apps/desktop"
    environment = {
        **os.environ,
        "OIDC_ISSUER": setting(values, "OIDC_ISSUER", f"https://{host}:{port}"),
        "OIDC_CLIENT_ID": setting(values, "OIDC_CLIENT_ID", "kai-desktop"),
        "OIDC_REDIRECT_URI": setting(values, "OIDC_REDIRECT_URI", "http://127.0.0.1:1420/callback"),
        "KAI_IDENTITY_URL": f"http://127.0.0.1:{setting(values, 'IDENTITY_PORT', '8003')}",
        "KAI_DESKTOP_CA_CERT_FILE": str(auth_dir(values) / "ca.crt"),
    }
    if dev:
        os.execvpe("npm", ["npm", "--prefix", str(app), "run", "tauri", "--", "dev"], environment)
    target = app / "src-tauri/target/debug/kai-desktop"
    os.execve(target, [str(target)], environment)


if __name__ == "__main__":
    tasks = {
        "env": ensure_env, "openai": check_openai, "trust-browser": trust_browser,
        "desktop": launch_desktop, "desktop-dev": lambda: launch_desktop(dev=True),
    }
    try:
        if len(sys.argv) != 2 or sys.argv[1] not in tasks:
            raise RuntimeError("Usage: local-env.py env|openai|trust-browser|desktop|desktop-dev")
        tasks[sys.argv[1]]()
    except (OSError, RuntimeError, ValueError) as error:
        # Generated passwords and the output of credential commands stay private.
        print(f"Local setup failed: {error}", file=sys.stderr)
        sys.exit(1)
