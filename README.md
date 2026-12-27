# kAI Desktop

For the shared kai-iac deployment with Google login and selectable RabbitMQ or JetStream, see [Homelab deployment](docs/homelab.md).

A lightweight reimplementation of the kAI platform. `svc-identity` uses Google for hosted sign-in or Authelia in standalone development and owns user access and consent. `svc-agent-mgmt` manages agents, skills, and MCP connectors. `svc-conversation` stores chat history, projects, runs, and file metadata. `svc-chat` accepts turns and streams replies from `wkr-agent`, the Python DeepAgents runtime. `svc-knowledge` ingests documents and exposes signed retrieval APIs for the MCP gateway. `svc-calendar` serves personal calendars and events through REST.

The [MCP gateway](docs/mcp-gateway.md) hosts built-in tools and handles MCP discovery, calls, and connector probes for the agent stack.

See the [desktop frontend specification](docs/frontend.md) for the feature roadmap and [the app runbook](apps/desktop/README.md) for development and packaging.

## Run the full stack

Install Docker with Compose, Python 3, and OpenSSL. Chat, titles, moderation, and document indexing call the OpenAI API directly: set `OPENAI_API_KEY` in `.env` before running `make up`. Install `certutil` from your distribution's NSS tools package for Chromium-family browser sign-in.

| Command | Effect |
| --- | --- |
| `make env` | Generates missing local credentials, TLS and OIDC keys, and Authelia test accounts. Keeps existing credentials. |
| `make up` | Prepares the environment, checks that `OPENAI_API_KEY` is set, and builds and starts the full Compose stack. |
| `make start` | Starts the full Compose stack using already-built service images. |
| `make status` | Shows running services and the exit status of one-time initializers. |
| `make trust-browser` | Trusts the current Authelia server certificate in your Chromium-family browser's user certificate store on Linux. |
| `make desktop` | Launches the local Tauri debug app and builds it on first use. Use `make desktop-build` to rebuild after frontend changes. |
| `make stop` | Stops the stack and keeps its containers for the next start. |
| `make down` | Removes the stack's containers and networks. Named volumes retain persistent data. |

Run `make trust-browser` after setup, then open `.local/accounts.json` privately for the generated `kaiadmin` and `kaimember` passwords and sign in with `make desktop`. See the [Identity runbook](docs/identity.md#local-setup) for TLS and account setup. The backend publishes its APIs on loopback.

The agent model picker lists the curated models in [infra/models/openai.json](infra/models/openai.json), with `gpt-4o-mini` as the default. Documents are embedded with `text-embedding-3-small`, truncated to the index's 1024 dimensions. Set `USE_MOCK_AGENT=true` for an Echo chat that makes no model calls. Cloud tools and connectors need their own provider configuration.

## Service runbooks

- [Run the identity stack and configure Authelia](docs/identity.md)
- [Run the Agent Service with Versity S3 Gateway](docs/agent.md)
- [Run the Conversation Service and migrate existing chat history](docs/conversation.md)
- [Run the Chat Service](docs/chat.md)
- [Run the Agent Worker and verify a chat turn](services/wkr-agent/README.md)
- [Run Knowledge and verify document ingestion](services/svc-knowledge/README.md)
- [Run the Calendar Service and migrate existing calendar data](docs/calendar.md)
- [Services](services/README.md)
- [Shared Go platform auth library](libs/platform-auth)

Run `make test` with Go 1.25 or later. Use uv for `make test-worker` and `make test-knowledge`. The Knowledge suite requires a disposable PostgreSQL database with pgvector.
