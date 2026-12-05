"""Regenerate the kAI Desktop architecture diagram set with Diagram Studio.

Run from the repository root with:

    python3 docs/diagrams/kai_desktop.py

The script uses the installed Diagram Studio skill. Set DIAGRAM_STUDIO_HOME if
the skill is installed somewhere other than ~/.agents/skills/diagram-studio.
"""

from pathlib import Path
import os
import sys


SKILL_HOME = Path(
    os.environ.get(
        "DIAGRAM_STUDIO_HOME",
        str(Path.home() / ".agents" / "skills" / "diagram-studio"),
    )
).expanduser()
sys.path.insert(0, str(SKILL_HOME / "scripts"))

import diagram
from c4 import boundary, diagram_key, element, relationship
from diagram import at, board, cell, comp, edge, grid, region


OUT = Path(__file__).resolve().parent / "generated"
FORMATS = ("png", "svg", "drawio", "pdf")
TARGET = "docx-landscape"


def _c4_element(cid, kind, name, description, technology="", icon=None, *, external=False, shape=None):
    return element(
        cid,
        kind,
        name,
        description,
        technology,
        icon,
        external=external,
        shape=shape,
    )


def context():
    """C4 system context for users and directly configured external systems."""
    member = _c4_element(
        "member",
        "Person",
        "Workspace member",
        "Uses kAI Desktop to work with agents, documents, conversations, and calendar data.",
        icon="user-round",
    )
    desktop = _c4_element(
        "desktop",
        "Software system",
        "Desktop client",
        "Starts sign-in and calls the kAI REST and streaming APIs.",
        "Browser or desktop app",
        "panels-top-left",
        external=True,
    )
    authelia = _c4_element(
        "authelia",
        "Software system",
        "Authelia",
        "Authenticates operator-provisioned accounts and issues OIDC tokens.",
        "OIDC provider",
        "shield-check",
        external=True,
    )
    platform = _c4_element(
        "platform",
        "Software system",
        "kAI Desktop platform",
        "Connects application identity, agents, documents, conversations, chat runs, and calendars.",
        "Go services and Python agent runtime",
        "server",
    )
    litellm = _c4_element(
        "litellm",
        "Software system",
        "Configured model endpoint",
        "Provides the OpenAI-compatible model API used by the worker.",
        "LiteLLM or compatible endpoint",
        "cpu",
        external=True,
    )
    mcp = _c4_element(
        "mcp",
        "Software system",
        "MCP connector services",
        "Provide configured third-party tools through the internal gateway.",
        "Streamable HTTP or legacy SSE",
        "plug-zap",
        external=True,
    )

    body = grid(
        cell(1, 3, member),
        cell(2, 2, authelia),
        cell(2, 3, desktop),
        cell(3, 2, litellm),
        cell(3, 3, platform),
        cell(3, 4, mcp),
        cols=4,
        template="1fr 1.15fr 1.25fr 1.15fr",
        row_gap=86,
        col_gap=130,
        style="padding:4px 6px",
    )
    edges = [
        relationship("member", "desktop", "uses", fs="bottom", ts="top"),
        relationship("desktop", "authelia", "authenticates", "OIDC", fs="left", ts="right", lside="above"),
        relationship("desktop", "platform", "calls REST/SSE", "HTTPS", t="key"),
        relationship("platform", "litellm", "requests completions", "OpenAI API", fs="left", ts="right", lside="above"),
        relationship("platform", "mcp", "invokes tools", "MCP", fs="right", ts="left", lside="above"),
    ]
    key = (
        "C4 system context. Solid cards are inside the kAI Desktop platform scope; dashed cards are external. "
        "The model endpoint and MCP connector services are configured integrations. Arrows point from caller to recipient."
    )
    return diagram.render(
        "kai_desktop_context",
        "kAI Desktop connects workspace members to identity and agent services",
        "Authelia issues sign-in tokens; the platform exposes REST and SSE APIs and can use configured model and MCP endpoints.",
        body + diagram_key(key),
        edges,
        width=1350,
        out_dir=str(OUT),
        formats=FORMATS,
        target=TARGET,
    )


def containers():
    """C4 container view of the in-repository service responsibilities."""
    identity = _c4_element(
        "identity", "Container", "Identity Service",
        "Owns application users, membership, invitations, consent, and signed principals.",
        "Go · Gin", "key-round", shape="card",
    )
    agents = _c4_element(
        "agents", "Container", "Agent Management",
        "Manages agent configuration, skills, connector links, and credentials.",
        "Go · Gin", "bot", shape="card",
    )
    chat = _c4_element(
        "chat", "Container", "Chat Service",
        "Accepts turns and relays live events over SSE.",
        "Go · Gin", "messages-square", shape="card",
    )
    conversation = _c4_element(
        "conversation", "Container", "Conversation Service",
        "Owns transcripts, run settlement, sandbox bindings, and artifact metadata.",
        "Go · Gin", "book-open", shape="card",
    )
    worker = _c4_element(
        "worker", "Container", "Agent Worker",
        "Runs DeepAgents turns and publishes durable checkpoints.",
        "Python · DeepAgents", "workflow", shape="card",
    )
    rabbitmq = _c4_element(
        "rabbitmq", "Container", "RabbitMQ",
        "Delivers turn jobs and durable checkpoints.",
        "AMQP", "list-ordered", shape="queue",
    )
    gateway = _c4_element(
        "gateway", "Container", "MCP Gateway",
        "Verifies signed identity and enforces connector tool allowlists.",
        "Python · FastMCP", "route", shape="card",
    )
    calendar = _c4_element(
        "calendar", "Container", "Calendar Service",
        "Serves personal calendars and events over REST and MCP.",
        "Go · Gin · MCP", "calendar-days", shape="card",
    )
    knowledge = _c4_element(
        "knowledge", "Container", "Knowledge Service",
        "Owns document uploads, ingestion, vector chunks, summaries, and retrieval.",
        "Python · FastAPI", "book-open", shape="card",
    )

    inner = grid(
        cell(1, 1, identity), cell(1, 2, agents), cell(1, 3, chat),
        cell(2, 1, conversation), cell(2, 2, worker), cell(2, 3, rabbitmq),
        cell(3, 1, calendar), cell(3, 2, gateway), cell(3, 3, knowledge),
        cols=3, row_gap=42, col_gap=92, template="1.1fr 1.1fr 1fr",
    )
    system = boundary(
        "kai-platform", "Software system", "kAI Desktop platform · service containers",
        inner,
        "Identity, Agent Management, Chat, Conversation, Worker, Calendar, Knowledge, and connector gateway.",
        "server",
    )
    edges = [
        relationship("chat", "agents", "checks", fs="left", ts="right", t="auth"),
        relationship("chat", "rabbitmq", "queues turn job", "AMQP", t="key"),
        relationship("rabbitmq", "worker", "delivers job", "AMQP", fs="left", ts="right", t="async"),
        relationship("worker", "conversation", "loads history", fs="left", ts="right", t="data"),
        relationship("worker", "agents", "loads agent and tools", "Internal API", fs="top", ts="bottom"),
        relationship("worker", "gateway", "discovers tools", "Internal HTTP"),
        relationship("gateway", "calendar", "lists events", fs="left", ts="right"),
        relationship("worker", "knowledge", "retrieves", fs="right", ts="left", ff=0.68, t="data"),
        relationship("gateway", "knowledge", "retrieves", fs="right", ts="left", t="data"),
    ]
    key = (
        "C4 container view. Each card is an application container in this repository; the queue outline marks "
        "asynchronous delivery. External providers are shown in system context, while data stores and Redis are "
        "shown in the Compose deployment and chat turn views. Knowledge owns document ingestion and retrieval; "
        "its dedicated pgvector store appears in the deployment view. Arrows show selected service calls."
    )
    return diagram.render(
        "kai_desktop_containers",
        "Go APIs route each agent turn to the Python worker",
        "Chat checks agent access and queues work; the worker loads configuration, replays history, and retrieves documents through Knowledge and the tool gateway.",
        system + diagram_key(key), edges,
        legend=["sync", "auth", "async", "data", "key"],
        legend_labels={
            "sync": "Synchronous request",
            "auth": "Identity and access",
            "async": "Queued work",
            "data": "Transcript or event data",
            "key": "Turn dispatch path",
        },
        width=1300, out_dir=str(OUT), formats=FORMATS, target=TARGET,
    )

def turn_flow():
    """Flow of a chat turn across durable jobs, transcript state, and live events."""
    body = board(
        at(1, 1, comp("client", "panels-top-left", "Desktop client", "Submits turns and opens SSE", cls="actor")),
        at(1, 2, comp("chat", "messages-square", "Chat Service", "Stores turns and relays live events")),
        at(1, 3, comp("rabbit", "list-ordered", "RabbitMQ", "Turn jobs and durable checkpoints", shape="queue")),
        at(1, 4, comp("worker", "workflow", "Agent Worker", "Runs the agent and publishes results")),
        at(2, 2, comp("conversation", "book-open", "Conversation Service", "Transcript, run settlement, and artifact metadata")),
        at(2, 4, comp("redis", "waves", "Redis Streams", "Replayable events and cancellation", shape="stream")),
        cols=[180, 210, 210, 200],
        gutters={1: 120, 2: 110, 3: 110},
        row_gutters={1: 70},
        row_gap=26,
    )
    edges = [
        edge("client", "chat", t="key", l="submits turn", fs="right", ts="left", lside="above", lt=0.7),
        edge("chat", "rabbit", t="async", l="queues job", fs="right", ts="left", lside="above"),
        edge("rabbit", "worker", t="async", l="delivers job", fs="right", ts="left", ff=0.35, tf=0.35),
        edge("worker", "rabbit", t="async", l="publishes", fs="left", ts="right", ff=0.7, tf=0.7),
        edge("chat", "conversation", t="sync", l="stores turn", fs="bottom", ts="top", tf=0.35),
        edge("rabbit", "conversation", t="async", l="delivers checkpoint", fs="bottom", ts="top", tf=0.72),
        edge("worker", "redis", t="data", l="publishes events", fs="bottom", ts="top"),
        edge("redis", "chat", t="data", l="replays events", fs="left", ts="right", tf=0.72, mx=598, lside="above"),
    ]
    return diagram.render(
        "kai_desktop_turn_flow",
        "RabbitMQ carries durable work; Redis carries live run events",
        "Chat stores the user turn and relays SSE; Conversation commits checkpoints while Redis keeps events replayable.",
        body,
        edges,
        legend=["sync", "async", "data", "key"],
        legend_labels={
            "sync": "Request or transcript write",
            "async": "Queued job or checkpoint",
            "data": "Live event data",
            "key": "User-facing turn path",
        },
        width=1350,
        out_dir=str(OUT),
        formats=FORMATS,
        target=TARGET,
    )

def identity_lifecycle():
    """Invitation and group synchronization while preserving explicit workspace choices."""
    W = "width:270px"
    body = grid(
        cell(1, 1, comp("admin", "user-round-cog", "Workspace administrator", "Adds the sign-in account", cls="actor", style=W)),
        cell(1, 2, comp("authelia", "shield-check", "Authelia local account", "Operator-managed users.yml and OIDC", style=W)),
        cell(2, 1, comp("member", "user-round", "Workspace member", "Signs in with authorization code + PKCE", cls="actor", style=W)),
        cell(2, 2, comp("desktop", "panels-top-left", "Desktop client", "Sends the access token to POST /me/sync", style=W)),
        cell(3, 2, comp("identity", "key-round", "Identity sync", "Verifies claims and resolves the kAI user", style=W)),
        cell(4, 2, comp("invite-check", "circle-help", "Pending invitation matches?", "Subject or verified email", cls="dec", shape="decision", style="width:250px")),
        cell(5, 1, comp("invited", "users-round", "Apply invitation", "Invited role and groups become MANUAL", style=W)),
        cell(5, 3, comp("default", "users", "Apply default access", "MEMBER role plus claim-derived groups", style=W)),
        cell(6, 2, comp("membership", "shield-check", "Persist workspace access", "Keep MANUAL roles and explicit group exclusions", cls="primary", style=W)),
        cell(7, 2, comp("postgres", "database", "Identity PostgreSQL", "Users, memberships, invitations, and consent", shape="database", style=W)),
        cols=3,
        template="1fr 1.2fr 1fr",
        row_gap=30,
        col_gap=64,
    )
    edges = [
        edge("admin", "authelia", l="provisions account", fs="right", ts="left"),
        edge("member", "authelia", l="authenticates", fs="right", ts="left"),
        edge("authelia", "desktop", l="returns signed token"),
        edge("desktop", "identity", l="POST /me/sync"),
        edge("identity", "invite-check"),
        edge("invite-check", "invited", l="yes", fs="left", ts="right"),
        edge("invite-check", "default", l="no", fs="right", ts="left"),
        edge("invited", "membership", fs="bottom", ts="top", tf=0.35),
        edge("default", "membership", fs="bottom", ts="top", tf=0.7),
        edge("membership", "postgres", l="commits transaction"),
    ]
    return diagram.render(
        "kai_desktop_identity_lifecycle",
        "Identity sync applies invitations while preserving manual access choices",
        "Authelia accounts are operator-provisioned; Identity maps signed claims to workspace membership and stores the result in PostgreSQL.",
        body,
        edges,
        legend=["sync", "auth", "data"],
        legend_labels={
            "sync": "Application request",
            "auth": "OIDC identity",
            "data": "Durable membership state",
        },
        width=1100,
        out_dir=str(OUT),
        formats=FORMATS,
        target="docx-portrait",
    )


def deployment():
    """Compose services and overlays around the shared local stateful containers."""
    body = board(
        at(1, 1, comp("desktop", "panels-top-left", "Desktop client", "Sign-in and API calls", cls="actor")),
        at(1, 2, comp("authelia", "shield-check", "Authelia", "Base · local accounts and OIDC")),
        at(1, 3, comp("identity", "key-round", "svc-identity", "Base · user, membership, invite, consent")),
        at(1, 4, comp("agents", "bot", "svc-agent-mgmt", "Agent overlay · agents, skills, connectors")),
        at(1, 5, comp("postgres", "database", "PostgreSQL", "Shared host · service-owned databases", shape="database")),
        at(2, 1, comp("ext-model", "cpu", "LiteLLM endpoint", "Configured OpenAI-compatible model API", shape="card")),
        at(2, 2, comp("chat", "messages-square", "svc-chat", "Chat overlay · run ownership and SSE")),
        at(2, 3, comp("conversation", "book-open", "svc-conversation", "Conversation overlay · transcript and artifacts")),
        at(2, 4, comp("worker", "workflow", "wkr-agent", "Worker overlay · Python runtime")),
        at(2, 5, comp("rabbit", "list-ordered", "RabbitMQ", "Conversation overlay · job and checkpoint queues", shape="queue")),
        at(3, 1, comp("external-mcp", "plug-zap", "MCP connector services", "Configured external tools", shape="card")),
        at(3, 2, comp("gateway", "route", "svc-mcp-gateway", "Optional gateway overlay · connector policy")),
        at(3, 3, comp("calendar", "calendar-days", "svc-calendar", "Optional Calendar overlay · REST and MCP")),
        at(3, 4, comp("knowledge", "book-open", "svc-knowledge", "Knowledge overlay · document ingestion and retrieval")),
        at(3, 5, comp("knowledge-postgres", "database", "Knowledge PostgreSQL", "Dedicated pgvector index", shape="database")),
        at(4, 4, comp("redis", "waves", "Redis", "Chat overlay · event streams and cancellation", shape="stream")),
        at(4, 5, comp("seaweed", "archive", "SeaweedFS", "Agent / Conversation overlays · S3 files and artifacts", shape="object-storage")),
        cols=[165, 195, 195, 195, 185],
        regions=[
            region("outside", "Desktop and configured providers", cols=1, rows=(1, 3), tone="outside"),
            region("compose", "Application containers", cols=(2, 4), rows=(1, 3), tone="deep", sub="Base plus additive overlays on the backend network"),
            region("stateful", "Databases and broker", cols=5, rows=(1, 3), sub="Service DBs · RabbitMQ"),
            region("storage", "Event and file storage", cols=(4, 5), rows=(4, 4), sub="Redis streams and S3-compatible artifacts"),
        ],
        gutters={1: 60, 2: 92, 3: 30, 4: 105},
        row_gap=26,
    )
    edges = [
        edge("desktop", "authelia", t="auth", l="signs in", fs="right", ts="left"),
        edge("authelia", "identity", t="auth", l="issues claims", fs="right", ts="left", lside="above"),
        edge("agents", "postgres", t="data", l="writes data", fs="right", ts="left", lside="above"),
        edge("worker", "rabbit", t="async", l="consumes jobs", fs="right", ts="left", lside="above", lt=0.5),
        edge("gateway", "external-mcp", t="egress", l="calls tools", fs="left", ts="right", lside="above"),
        edge("knowledge", "knowledge-postgres", t="data", l="stores vectors", fs="right", ts="left", lside="above", lt=0.5),
    ]
    return diagram.render(
        "kai_desktop_deployment",
        "Compose overlays assemble app services around their stateful dependencies",
        "The base file starts PostgreSQL, Authelia, and Identity; overlays add Agent, Chat, Conversation, Worker, Knowledge, Calendar, and MCP Gateway services.",
        body,
        edges,
        legend=["sync", "auth", "async", "data", "egress", "rg-outside", "rg-deep", "rg-zone"],
        legend_labels={
            "sync": "Synchronous API call",
            "auth": "OIDC sign-in and token validation",
            "async": "RabbitMQ work and checkpoints",
            "data": "Persistent or event data",
            "egress": "Connector request leaves the Compose network",
            "rg-outside": "Desktop and configured providers",
            "rg-deep": "Compose application containers",
            "rg-zone": "Stateful dependencies",
        },
        width=1400,
        out_dir=str(OUT),
        formats=FORMATS,
        target=TARGET,
    )


def main():
    diagram.set_theme("plan")
    results = [context(), containers(), turn_flow(), identity_lifecycle(), deployment()]
    warnings = [(Path(result["png"]).name, warning) for result in results for warning in result["warnings"]]
    if warnings:
        print("\nLint warnings:")
        for name, warning in warnings:
            print(f"- {name}: {warning}")
    return 1 if warnings else 0


if __name__ == "__main__":
    raise SystemExit(main())
