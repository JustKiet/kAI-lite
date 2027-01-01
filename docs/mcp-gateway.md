# MCP gateway

See the [Composio marketplace](composio-marketplace.md) to install apps and choose individual actions for saved agents.

The optional [Google Sheets connector](oauth-proposal.md#connecting-google-sheets) adds a read-only tool to saved agents and selects the acting user’s grant for every invocation. Agent Management handles OAuth and calls Google directly by default. Users can opt into [Composio execution](sheets-local.md#4-read-the-real-cells) when linking their account. Both services leave Sheets off by default.

`svc-mcp-gateway` hosts Calendar and Exa tools with FastMCP and makes upstream MCP calls for every user-configured connector. The Agent Compose overlay starts it on the service network. Tool names retain the `<connector-slug>_<tool>` format and existing connector attachments use their stored built-in keys.

The worker sends `X-Kai-Agent-ID` and a signed `X-Platform-Identity` for the acting user to `/mcp`. The gateway checks the user's agent toolset and enforces the attachment's tool allowlist on listing and invocation. A run with no agent sends `default`, whose only connector is web search (`exa`). It has no Documents or Calendar tools: a run that can read private documents or the calendar should not also be able to send queries to a third-party search service, because of prompt-injection exfiltration. Adding a built-in means adding its key to `defaultAgentBuiltins` in Agent Management. See [Default agent](agent.md#default-agent) for what still reaches such a run. Duplicate connector slugs are skipped to avoid routing an ambiguous tool name to the wrong connector. Agent Management stores the connector catalog, attachments, encrypted credentials, OAuth registrations and callbacks. It authenticates gateway credential grants with a separate key and binds each grant to the acting user, agent, connector and current upstream URL.

## Configure and roll out

Generate an independent `MCP_GATEWAY_SIGNING_KEY` with `openssl rand -hex 32` and set it in `.env`. The deployment shares that key with Agent Management, the gateway and Calendar. The worker receives the platform signing key and a gateway URL. Set `CALENDAR_SERVICE_URL=http://svc-calendar:8005` when using the Calendar overlay, and set `EXA_API_KEY` to enable web search. Existing deployments move Calendar configuration to the service URL and configure the Exa key on the gateway.

```bash
docker compose -f compose.yaml -f compose.agent.yaml \
  -f compose.conversation.yaml -f compose.chat.yaml -f compose.worker.yaml \
  -f compose.calendar.yaml up -d --build
```

Roll out Agent Management, the gateway, Calendar and the worker together because their internal contracts change together. Leave the existing databases and OAuth callback configuration in place. For a rollback, redeploy the prior versions of those services together.

`GET /health` checks the gateway process. `GET /ready` checks its Agent Management dependency. The gateway bounds discovery per upstream and keeps healthy connectors available when one fails. It supports Streamable HTTP and legacy SSE upstreams. Remote connectors and probes share the same origin and outbound address checks. Configure private operator-approved connector hosts with `MCP_INTERNAL_HOST_ALLOWLIST` on both Agent Management and the gateway.

## Knowledge port

`KnowledgePort` in `services/svc-mcp-gateway/knowledge.py` defines the four Documents capabilities. The gateway exposes the `documents` built-in when it receives a port implementation. The Knowledge Compose overlay supplies `KNOWLEDGE_SERVICE_URL` to enable its signed HTTP adapter.

The Knowledge migration exposes POST actions under `/internal/documents/retrieval/`.

| Tool | Knowledge action and input | Port result |
| --- | --- | --- |
| `retrieve_relevant_documents` | `semantic` with `query` | Ranked semantic hits with `document_id`, `document_title`, `chunk_index`, `text`, and `score`. |
| `get_document_summary` | `summary` with `document_id_or_name` | The summary for a visible ID or exact title, or null. |
| `get_document_pages` | `pages` with `document_id_or_name` and optional `page_number`, `start_page`, and `end_page` | Numbered page text, total pages, and `next_page` when the response is truncated. A single page takes precedence over a range. The response is limited to 30 pages with a soft 60,000-character cap. Missing or inaccessible documents produce an error object with an empty `pages` array. |
| `search_documents_by_title` | `titles` with `query` | Up to 20 visible, case-insensitive title matches with ID, title, page count, and ingestion status. |

Every method receives the kAI user ID from the verified gateway request. The HTTP adapter signs that acting user when calling Knowledge. Knowledge applies its scope checks to search, title resolution, summaries and pages, and owns indexing, embedding, pagination and document storage.

## Verify

Run `make test-mcp-gateway`, `make test-worker`, and `go test ./...`. Gateway tests cover the built-in catalog, acting-user Calendar calls, allowlist changes, Exa formatting, the Documents port, legacy SSE, OAuth refresh and upstream failure isolation. The Calendar and Agent Management integration suites exercise PostgreSQL-backed domain operations and credential grants.
