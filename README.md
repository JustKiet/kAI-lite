# kAI Desktop

A lightweight reimplementation of the kAI platform. `svc-identity` uses Authentik for sign-in and owns user access and consent. `svc-agent-mgmt` manages agents, skills, and MCP connectors.

- [Run the identity stack and configure Authentik](docs/identity.md)
- [Run the Agent Service with SeaweedFS](docs/agent.md)
- [Services](services/README.md)
- [Shared Go platform auth library](libs/platform-auth)

Run `make test` with Go 1.25 or later.
