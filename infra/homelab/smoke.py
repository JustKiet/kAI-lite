"""Start the built images with isolated disposable providers and no published ports."""

import base64
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time

import yaml

ROOT = Path(__file__).resolve().parents[2]


def smoke(tmp):
    project = "kai-test-" + secrets.token_hex(6)
    stack = yaml.safe_load((ROOT / "compose.homelab.yaml").read_text())
    provider = os.environ.get("QUEUE_PROVIDER", "rabbitmq")
    if provider not in ("nats", "rabbitmq"):
        raise ValueError("unknown provider")
    broker = yaml.safe_load((ROOT / f"compose.homelab.{provider}.yaml").read_text())
    passwords = {
        key: secrets.token_hex(20)
        for key in ("INIT", "CHAT", "WORKER", "KNOWLEDGE", "CONVERSATION")
    }
    stack["networks"] = {
        n: {"internal": True}
        for n in ("default", "broker", "postgres", "storage", "redis")
    }
    services = stack["services"]
    signing = secrets.token_hex(32)
    mcp_signing = secrets.token_hex(32)
    key = subprocess.check_output(["openssl", "genrsa", "2048"], text=True)
    roles = {
        "svc-agent-mgmt": "agent",
        "svc-calendar": "calendar",
        "svc-chat": "chat",
        "svc-conversation": "conversation",
        "svc-identity": "identity",
        "svc-knowledge": "knowledge",
    }
    sql = []
    for service, name in roles.items():
        sql += [
            f"CREATE USER kai_{name} PASSWORD 'fixture';",
            f"CREATE DATABASE kai_{name} OWNER kai_{name};",
        ]
    sql += [
        r"\connect kai_knowledge",
        "CREATE EXTENSION vector;",
        "CREATE EXTENSION pg_trgm;",
    ]
    (tmp / "init.sql").write_text("\n".join(sql))
    (tmp / "redis.acl").write_text(
        "user default off\nuser test on >fixture ~* &* +@all\n"
    )
    for n, s in services.items():
        s.pop("ports", None)
        s["restart"] = "no"
        if "healthcheck" in s:
            s["healthcheck"]["interval"] = "2s"
            s["healthcheck"]["retries"] = 60
        if n == "redis":
            continue
        s.pop("build")
        s["image"] = "kai-homelab-" + n
        env = s["environment"]
        if n in broker["services"]:
            if provider == "rabbitmq":
                s["networks"].append("broker")
            else:
                s["depends_on"].update(broker["services"][n]["depends_on"])
            env.update(broker["services"][n]["environment"])
        fields = {
            k: signing
            for k in (
                env["KAI_REQUIRED"] + " " + env.get("KAI_BROKER_KEYS", "")
            ).split()
        }
        values = dict(
            MCP_GATEWAY_SIGNING_KEY=mcp_signing,
            GOOGLE_CLIENT_ID="test.apps.googleusercontent.com",
            KAI_SESSION_PRIVATE_KEY=key,
            RABBITMQ_URL="amqp://fixture:fixture@rabbitmq:5672/kai",
            REDIS_URL="redis://test:fixture@redis:6379/0",
            POSTGRES_PASSWORD="fixture",
            S3_ACCESS_KEY="fixture",
            S3_SECRET_KEY="fixture-storage",
        )
        if "NATS_USER" in env:
            values["NATS_PASSWORD"] = passwords[env["NATS_USER"].split("-")[-1].upper()]
        if n in roles:
            role = "kai_" + roles[n]
            values["DATABASE_URL"] = (
                f"postgres://{role}:fixture@postgres:5432/{role}?sslmode=disable"
            )
        for k in fields:
            if k.endswith("_ENCRYPTION_KEY"):
                fields[k] = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
            elif k in values:
                fields[k] = values[k]
        (tmp / (n + ".json")).write_text(json.dumps(fields))
    services["postgres"] = dict(
        image="pgvector/pgvector:0.8.7-pg17-bookworm",
        networks=["postgres"],
        environment={"POSTGRES_PASSWORD": "fixture"},
        volumes=[f"{tmp}/init.sql:/docker-entrypoint-initdb.d/init.sql:ro"],
        healthcheck=dict(
            test=["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
            interval="2s",
            retries=30,
        ),
    )
    services["rabbitmq"] = dict(
        image="rabbitmq:4.3.6-management-alpine",
        networks=["broker"],
        environment=dict(
            RABBITMQ_DEFAULT_USER="fixture",
            RABBITMQ_DEFAULT_PASS="fixture",
            RABBITMQ_DEFAULT_VHOST="kai",
        ),
        healthcheck=dict(
            test=["CMD", "rabbitmq-diagnostics", "-q", "check_port_connectivity"],
            interval="5s",
            retries=15,
        ),
    )
    services["versity"] = dict(
        image="ghcr.io/versity/versitygw:v1.11.0",
        networks=["storage"],
        tmpfs=["/data"],
        environment=dict(
            ROOT_ACCESS_KEY="fixture",
            ROOT_SECRET_KEY="fixture-storage",
            VGW_BACKEND="posix",
            VGW_BACKEND_ARG="/data",
            VGW_PORT=":8333",
            VGW_REGION="us-east-1",
        ),
    )
    if provider == "nats":
        del services["rabbitmq"]
        stack["volumes"]["nats-data"] = {}
        for n in ("nats", "nats-init"):
            services[n] = broker["services"][n]
        services["nats-init"].pop("build")
        services["nats-init"]["image"] = "kai-homelab-nats-init"
        (tmp / "nats.json").write_text(
            json.dumps({f"NATS_{k}_PASSWORD": v for k, v in passwords.items()})
        )
        (tmp / "nats-init.json").write_text(
            json.dumps({"NATS_PASSWORD": passwords["INIT"]})
        )
    for n, s in services.items():
        for network, dependency in (("postgres", "postgres"), ("broker", "rabbitmq")):
            if network in s.get("networks", []) and n != dependency:
                s.setdefault("depends_on", {})[dependency] = {
                    "condition": "service_healthy"
                }
    fixture = tmp / "fixture.yaml"
    fixture.write_text(yaml.safe_dump(stack))
    command = [
        "docker",
        "compose",
        "--env-file",
        "/dev/null",
        "--project-directory",
        str(ROOT),
        "-p",
        project,
        "-f",
        str(fixture),
    ]
    env = dict(
        os.environ, KAI_RUNTIME=str(tmp), KAI_SESSION_ISSUER="https://test.invalid"
    )
    try:
        subprocess.run(
            command + ["up", "-d", "--no-build", "--wait", "--wait-timeout", "180"],
            check=True,
            env=env,
        )
        for _ in range(20):
            if provider == "rabbitmq":
                rows = subprocess.check_output(
                    command
                    + [
                        "exec",
                        "-T",
                        "rabbitmq",
                        "rabbitmqctl",
                        "list_queues",
                        "-p",
                        "kai",
                        "name",
                        "consumers",
                    ],
                    env=env,
                    text=True,
                )
                active = {
                    line.split()[0]
                    for line in rows.splitlines()
                    if len(line.split()) == 2
                    and line.split()[1].isdigit()
                    and int(line.split()[1]) > 0
                }
                if {"llm_queue", "checkpoint_queue", "ingestion_queue"} <= active:
                    print(rows)
                    break
            else:
                data = json.loads(
                    subprocess.check_output(
                        command
                        + [
                            "exec",
                            "-T",
                            "nats",
                            "wget",
                            "-qO-",
                            "http://127.0.0.1:8222/varz",
                        ],
                        env=env,
                    )
                )
                if data["connections"] >= 4:
                    print("All four NATS clients connected")
                    break
            time.sleep(2)
        else:
            raise RuntimeError("Queue clients did not become ready")
    except (subprocess.CalledProcessError, RuntimeError):
        subprocess.run(command + ["logs", "--tail", "5"], env=env)
        raise
    finally:
        subprocess.run(command + ["down", "-v", "--timeout", "5"], check=True, env=env)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        smoke(Path(directory))
