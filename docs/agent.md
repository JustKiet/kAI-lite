# Agent Service

`svc-agent-mgmt` is the Go port of the Python Agent Service. It owns agent configuration, reusable skills, MCP connector definitions, per-user connector credentials, and the worker's resolved toolset. PostgreSQL stores metadata and SeaweedFS stores skill files through its S3 API. Identity resolves the application users, organization roles, and group memberships used in authorization.

## Local setup

1. Complete [Identity setup](identity.md) so the desktop client can sign in through Authelia.
2. Fill the Agent Service and MCP gateway settings in your local `.env`. Generate independent values for `AGENT_DB_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, and `MCP_GATEWAY_SIGNING_KEY` with `openssl rand -hex 32`. Generate `MCP_ENCRYPTION_KEY` with `openssl rand -base64 32 | tr '+/' '-_'`.
3. Start the stack from the repository root.

   ```sh
   docker compose -f compose.yaml -f compose.agent.yaml up -d --build
   curl -fsS http://localhost:8002/health
   ```

The Compose overlay creates a dedicated `agent` database and role on the identity stack's PostgreSQL server. It also works with a PostgreSQL volume created by the base Compose file. SeaweedFS starts with authenticated S3 access, an `agent-skills` bucket, and a persistent volume. The HTTP ports for Agent Service and S3 bind to loopback by default. [SeaweedFS mini setup](https://github.com/seaweedfs/seaweedfs/wiki/Quick-Start-with-weed-mini)

## Integrations

| Configuration | Purpose |
| --- | --- |
| `S3_ENDPOINT` | Private URL used by the Go service for S3 operations. The Compose overlay uses `http://seaweedfs:8333`. |
| `S3_PUBLIC_ENDPOINT` | Browser-reachable URL used to sign upload and file-download URLs. Compose defaults to `http://localhost:8333`. |
| `S3_WORKER_ENDPOINT` | URL used to sign bundle downloads for signed worker requests. Set it to a hostname reachable from the worker's execution environment. Compose defaults to `http://seaweedfs:8333`. |
| `LITELLM_BASE_URL`, `LITELLM_MASTER_KEY` | Optional curated catalog loaded from LiteLLM's `/v1/model/info`. The service keeps the last successful catalog if refresh fails and accepts explicit model IDs while the catalog is empty. |
| `PUBLIC_BASE_URL` | Browser-facing URL of the Agent Service or gateway. OAuth providers return to `/mcp-connectors/oauth/callback`. An HTTPS base enables the OAuth client metadata document. |
| `OAUTH_RETURN_ORIGINS`, `CORS_ALLOW_ORIGINS` | Comma-separated OAuth redirect and API CORS origins. Defaults are `http://localhost:1420,tauri://localhost,http://tauri.localhost`. |
| `MCP_INTERNAL_HOST_ALLOWLIST` | Comma-separated hostnames trusted for private network connections and plain HTTP. External connector registration, probe, and OAuth discovery use the outbound URL policy. |
| `MCP_GATEWAY_URL`, `MCP_GATEWAY_SIGNING_KEY` | Internal gateway address and signing key for connector inspection, the built-in catalog, and upstream credential grants. |

The desktop API uses an Authelia access token and Identity's principal resolver. The [Agent Worker](../services/wkr-agent/README.md) sets `AGENT_SERVICE_URL` to `http://svc-agent-mgmt:8002` in Compose and sends a signed `X-Platform-Identity` naming the acting user. Keep `/internal/*` on the service network. OAuth callbacks and the client metadata document are public routes.

The [MCP gateway](mcp-gateway.md) supplies the built-in tool catalog and handles connector discovery, execution, and probes. Agent Management stores connector records and issues credentials to the gateway using a separate signing key.

Agent and skill visibility is fixed at creation. The management lists include hidden resources the caller may edit. The default lists follow workspace membership. A skill or connector linked by an agent manager is available through that agent to authorized runners. Connector credentials stay with the user who supplied them. If a connector's URL, authentication type, or credential header changes, users reconnect to the new configuration.

## HTTP API

| Routes | Behavior |
| --- | --- |
| `/agents`, `/agents/{id}`, `/agents/{id}/duplicate` | CRUD and personal copies, including the connector links the caller can use. |
| `/skills`, `/skills/{id}`, `/skills/{id}/files` | Author, list, edit, and delete skills. The skill detail includes `skill_md`. The file download route returns a presigned URL. |
| `/skills/upload-url`, `/skills/confirm-upload` | Request a 30-minute presigned ZIP PUT, upload to SeaweedFS, then confirm. ZIP validation checks paths, file types, sizes, and the root `SKILL.md` before making the skill available. |
| `/agents/{id}/skills`, `/agents/{id}/skills/{skill_id}`, `/agents/{id}/skills/bundle` | Manage skill attachments and resolve the files for a run. |
| `/mcp-connectors`, `/agents/{id}/connectors` | Manage definitions, probe or test servers, attach connectors with a tool allowlist, and connect with a static header or OAuth. |
| `/internal/agents/{id}/toolset` | Resolve connector metadata and connection prompts for a worker turn. Requires a signed platform identity with an acting user. |
| `/internal/mcp-gateway/agents/{id}/toolset`, `/internal/mcp-gateway/agents/{id}/connectors/{id}/credential` | Resolve upstream MCP connections and issue a connector credential to the gateway. Requires a gateway signature with an acting user. |
| `/models`, `/health` | Retrieve the model catalog and check service liveness. |

## Migrating existing data

The sibling `llm-microservice` checkout is the reference. Its `docs/services/agent.md`, `docs/reference/interfaces.md`, `backends/agent-service`, and `backends/agent-worker` cover the service and worker contracts.

For a cutover rehearsal, use a fresh destination database and bucket.

1. Resolve the old application user, organization, and group IDs against `svc-identity` before importing. Preserve those IDs where possible. If they changed, prepare a mapping for agent and skill owners, connector owners, credential users, and shared scopes. Keep `skills.blob_prefix` aligned with the object keys.
2. Copy existing skill objects from the MinIO bucket to the SeaweedFS bucket with an S3-compatible copy tool. Preserve the full keys, including the `users/{user_id}/skills/{skill_id}/` prefix. In-progress ZIP uploads can be started again after cutover.
3. Import the legacy PostgreSQL rows for `agent_configs`, `skills`, `mcp_connectors`, `agent_skills`, `agent_mcp_connectors`, `mcp_oauth_clients`, and `mcp_credentials`. Import parent rows before links and credentials. Keep the legacy Fernet key if importing encrypted credentials. OAuth registrations must still match the configured callback URL. Start new OAuth flows at the new endpoint.
4. Verify privately owned and shared agents, presigned downloads, connector credentials, and worker toolset resolution against the rehearsal. Pause writes to the old service for the final data copy, then switch the gateway and worker to the new URL.

## Development

The service keeps one deployable HTTP API while separating its domain code into Go packages:

| Package | Owns |
| --- | --- |
| `internal/agent` | Agent CRUD, visibility, and duplication |
| `internal/skill` | Skill CRUD, upload/import, files, and agent-skill links |
| `internal/mcpconnector` | Connector CRUD, credentials, OAuth, probing, agent links, and worker toolsets |
| `internal/catalog` | LiteLLM model catalog |
| `internal/app` | Dependency wiring and route composition |
| `internal/platform` | Shared HTTP/auth handling, access rules, PostgreSQL setup, and common utilities |

Gin registers the HTTP routes. Ent generates the query client from the Go schemas in `services/svc-agent-mgmt/internal/ent/schema/`. The embedded PostgreSQL schema still provisions the database and preserves the legacy table layout. After changing the Go schemas, regenerate the query client with Go 1.25.

```sh
go generate ./services/svc-agent-mgmt/internal/ent
```

## Verification

Run `go test ./...` and `go vet ./...` from the repository root. The Agent Service integration test uses PostgreSQL and SeaweedFS when the following variables point to disposable infrastructure.

- `AGENT_TEST_DATABASE_URL`
- `AGENT_TEST_S3_ENDPOINT` and `AGENT_TEST_S3_BUCKET`
- `AGENT_TEST_S3_ACCESS_KEY` and `AGENT_TEST_S3_SECRET_KEY`

The database user needs permission to create and drop its test schema. The test uses unique object prefixes in the existing S3 bucket. Run the integration test directly with the following command.

```sh
go test -count=1 -run TestAgentHTTPAgainstPostgresAndSeaweedFS ./services/svc-agent-mgmt/internal/app
```
