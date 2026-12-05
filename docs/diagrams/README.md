# kAI Desktop diagrams

These diagrams use the Diagram Studio **plan** theme and are generated from [kai_desktop.py](kai_desktop.py). The set is based on the current implementation and the service runbooks.

| View | What it shows |
| --- | --- |
| [System context](generated/kai_desktop_context.png) · [editable draw.io](generated/kai_desktop_context.drawio) | Workspace members, the desktop client, kAI Desktop, Authelia, and configured model/MCP integrations. |
| [Core containers](generated/kai_desktop_containers.png) · [editable draw.io](generated/kai_desktop_containers.drawio) | Identity, Agent Management, Chat, Conversation, Worker, Knowledge, Calendar, MCP Gateway, and their selected service calls. |
| [Chat turn flow](generated/kai_desktop_turn_flow.png) · [editable draw.io](generated/kai_desktop_turn_flow.drawio) | RabbitMQ jobs/checkpoints, Conversation persistence, Redis event replay, and SSE delivery. |
| [Identity lifecycle](generated/kai_desktop_identity_lifecycle.png) · [editable draw.io](generated/kai_desktop_identity_lifecycle.drawio) | OIDC sign-in, `/me/sync`, invitation matching, default access, and preservation of manual role/group choices. |
| [Compose deployment](generated/kai_desktop_deployment.png) · [editable draw.io](generated/kai_desktop_deployment.drawio) | Base and additive Compose overlays, including Knowledge's dedicated pgvector database. |

The [contact sheet](generated/overview.png) shows the full set. Each view is also exported as SVG and PDF beside its PNG and draw.io file.

## Regenerate

Install the Diagram Studio skill with Playwright and Chromium available, then run from the repository root:

```sh
python3 docs/diagrams/kai_desktop.py
```

If the skill is installed in a non-default location, set `DIAGRAM_STUDIO_HOME` to its directory. The script renders all four formats and reports Diagram Studio geometry and legibility lint results.

## Source references

- [Identity setup and account sync](../identity.md)
- [Agent Management](../agent.md)
- [Chat](../chat.md)
- [Conversation](../conversation.md)
- [MCP Gateway](../mcp-gateway.md)
- [Calendar](../calendar.md)
- [Knowledge service](../../services/svc-knowledge/README.md)
- [Worker runtime](../../services/wkr-agent/README.md)
- Compose service definitions: `compose.yaml` and the `compose.*.yaml` overlays at the repository root.
