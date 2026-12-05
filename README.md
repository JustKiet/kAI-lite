# kAI Desktop

A lightweight reimplementation of the kAI platform. `svc-identity` uses Authelia for sign-in and owns user access and consent. `svc-agent-mgmt` manages agents, skills, and MCP connectors. `svc-conversation` stores chat history, projects, runs, and file metadata. `svc-chat` accepts turns and streams replies from the Worker. `svc-calendar` serves personal calendars and events through REST and MCP.

- [Run the identity stack and configure Authelia](docs/identity.md)
- [Run the Agent Service with SeaweedFS](docs/agent.md)
- [Run the Conversation Service and migrate existing chat history](docs/conversation.md)
- [Run the Chat Service and connect the Worker](docs/chat.md)
- [Run the Calendar Service and migrate existing calendar data](docs/calendar.md)
- [Services](services/README.md)
- [Shared Go platform auth library](libs/platform-auth)

Run `make test` with Go 1.25 or later.
