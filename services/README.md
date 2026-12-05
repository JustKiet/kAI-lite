# Services

- [`svc-identity`](svc-identity/) handles workspace membership, invitations, profile settings, consent, and principal lookup. [Setup and HTTP API](../docs/identity.md)
- [`svc-agent-mgmt`](svc-agent-mgmt/) manages agent configuration, SeaweedFS-backed skills, and MCP connectors. [Setup and HTTP API](../docs/agent.md)
- [`svc-mcp-gateway`](svc-mcp-gateway/) serves agent-scoped MCP tools and connects to upstream servers. [Setup and security](../docs/mcp-gateway.md)
- [`svc-conversation`](svc-conversation/) owns conversations, projects, run settlement, and artifacts. [Setup and HTTP API](../docs/conversation.md)
- [`svc-chat`](svc-chat/) validates and saves incoming turns, dispatches the Worker, and relays live replies. [Setup and HTTP API](../docs/chat.md)
- [`wkr-agent`](wkr-agent/) runs the Python agent and publishes live replies and durable checkpoints. [Setup and runtime contracts](wkr-agent/README.md)
- [`svc-knowledge`](svc-knowledge/) owns document uploads, ingestion, and vector search for the gateway's Documents connector. [Setup and HTTP API](svc-knowledge/README.md)
- [`svc-calendar`](svc-calendar/) owns personal calendars, events, attendees, and recurring series. [Setup and HTTP API](../docs/calendar.md)
