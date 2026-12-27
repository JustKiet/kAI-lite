"""Check hosted Compose topology offline or confirm the running project."""

import argparse
import os
import subprocess
from urllib.request import ProxyHandler, build_opener

SERVICES = {
    "svc-chat",
    "svc-agent-mgmt",
    "svc-identity",
    "svc-conversation",
    "svc-mcp-gateway",
    "svc-calendar",
    "svc-knowledge",
    "wkr-agent",
    "redis",
}


def check(provider, running):
    env = dict(os.environ)
    if not running:
        env.update(
            KAI_RUNTIME="/run/kai-synthetic", KAI_SESSION_ISSUER="https://test.invalid"
        )
    if provider not in ("rabbitmq", "nats"):
        raise SystemExit("Choose rabbitmq or nats")
    command = [
        "docker",
        "compose",
        "--env-file",
        "/dev/null",
        "-p",
        "kai-homelab",
        "-f",
        "compose.homelab.yaml",
        "-f",
        f"compose.homelab.{provider}.yaml",
    ]

    def names(*args):
        return set(
            subprocess.check_output(command + list(args), env=env, text=True).split()
        )

    expected = SERVICES.copy()
    if provider == "nats":
        expected.add("nats")
        if not running:
            expected.add("nats-init")
    actual = (
        names("ps", "--services", "--status", "running")
        if running
        else names("config", "--services")
    )
    if actual != expected:
        raise SystemExit(
            f"{provider} unexpected service difference: {sorted(expected ^ actual)}"
        )
    if running:
        http = build_opener(ProxyHandler({}))
        for port in range(8000, 8006):
            with http.open(f"http://127.0.0.1:{port}/health", timeout=4) as response:
                if response.status != 200:
                    raise SystemExit(f"Health probe failed on {port}")
    else:
        networks = {"default", "postgres", "storage", "redis"}
        if provider == "rabbitmq":
            networks.add("broker")
        if names("config", "--networks") != networks:
            raise SystemExit(f"{provider} unexpected networks")
    print(f"{provider}: {len(actual)} services checked")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--running", action="store_true")
    if parser.parse_args().running:
        check(os.environ.get("QUEUE_PROVIDER", "rabbitmq"), True)
    else:
        for backend in ("rabbitmq", "nats"):
            check(backend, False)
