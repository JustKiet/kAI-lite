# Agent Service

`svc-agent-mgmt` is the Go port of the Python Agent Service. It owns agent configuration, reusable skills, MCP connector definitions, per-user connector credentials, and the worker's resolved toolset. PostgreSQL stores metadata and Versity S3 Gateway stores skill files. Identity resolves the application users, organization roles, and group memberships used in authorization.

## Local setup

1. Complete [Identity setup](identity.md) so the desktop client can sign in through Authelia.
2. Fill the Agent Service and MCP gateway settings in your local `.env`. Generate independent values for `AGENT_DB_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, and `MCP_GATEWAY_SIGNING_KEY` with `openssl rand -hex 32`. Generate `MCP_ENCRYPTION_KEY` with `openssl rand -base64 32 | tr '+/' '-_'`.
3. Start the stack from the repository root.

   ```sh
   docker compose -f compose.yaml -f compose.agent.yaml up -d --build
   curl -fsS http://localhost:8002/health
   ```

The Compose overlay creates a dedicated `agent` database and role on the identity stack's PostgreSQL server. It also works with a PostgreSQL volume created by the base Compose file. Versity uses the POSIX backend with the persistent `object-storage-data` volume. Agent creates the `agent-skills` bucket if needed and applies the browser origins from `CORS_ALLOW_ORIGINS`. The HTTP ports for Agent Service and S3 bind to loopback by default. Filesystem backups of the Versity volume must preserve extended attributes, which hold S3 metadata. [Versity POSIX backend](https://github.com/versity/versitygw/wiki/POSIX-Backend)

## Integrations

| Configuration | Purpose |
| --- | --- |
| `S3_ENDPOINT` | Private URL used by the Go service for S3 operations. The Compose overlay uses `http://object-storage:8333`. |
| `S3_PORT` | Published S3 port, default `8333`. Existing `SEAWEEDFS_PORT` settings are accepted as a fallback. |
| `S3_PUBLIC_ENDPOINT` | Browser-reachable URL used to sign upload and file-download URLs. Compose defaults to `http://localhost:8333`. |
| `S3_WORKER_ENDPOINT` | URL used to sign bundle downloads for signed worker requests. Set it to a hostname reachable from the worker's execution environment. Compose defaults to `http://object-storage:8333`. The old `seaweedfs` hostname still resolves on the Compose network. |
| `MODEL_CATALOG_FILE` | Curated model catalog read at startup, in the shape of LiteLLM's `/v1/model/info` response. Compose mounts [infra/models/openai.json](../infra/models/openai.json). |
| `LITELLM_BASE_URL`, `LITELLM_MASTER_KEY` | Without `MODEL_CATALOG_FILE`, the catalog is refreshed from a LiteLLM gateway's `/v1/model/info`. The service keeps the last successful catalog if refresh fails and accepts explicit model IDs while the catalog is empty. |
| `PUBLIC_BASE_URL` | Browser-facing URL of the Agent Service or gateway. OAuth providers return to `/mcp-connectors/oauth/callback`. An HTTPS base enables the OAuth client metadata document. |
| `OAUTH_RETURN_ORIGINS`, `CORS_ALLOW_ORIGINS` | Comma-separated OAuth redirect and API CORS origins. Defaults are `http://localhost:1420,tauri://localhost,http://tauri.localhost`. |
| `MCP_INTERNAL_HOST_ALLOWLIST` | Comma-separated hostnames trusted for private network connections and plain HTTP. External connector registration, probe, and OAuth discovery use the outbound URL policy. |
| `MCP_GATEWAY_URL`, `MCP_GATEWAY_SIGNING_KEY` | Internal gateway address and signing key for connector inspection, the built-in catalog, and upstream credential grants. |

The desktop API uses an Authelia access token and Identity's principal resolver. The [Agent Worker](../services/wkr-agent/README.md) sets `AGENT_SERVICE_URL` to `http://svc-agent-mgmt:8002` in Compose and sends a signed `X-Platform-Identity` naming the acting user. Keep `/internal/*` on the service network. OAuth callbacks and the client metadata document are public routes.

The [MCP gateway](mcp-gateway.md) supplies the built-in tool catalog and handles connector discovery, execution, and probes. Agent Management stores connector records and issues credentials to the gateway using a separate signing key.

Agent and skill visibility is fixed at creation. The management lists include hidden resources the caller may edit. The default lists follow workspace membership. A skill or connector linked by an agent manager is available through that agent to authorized runners. Connector credentials stay with the user who supplied them. If a connector's URL, authentication type, or credential header changes, users reconnect to the new configuration.

## Default agent

A run that names no agent is the default kAI agent. Its only connector is web search, the `exa` built-in, resolved for the acting user as for an agent with it attached. The gateway offers `exa` only when `EXA_API_KEY` is set, so without the key the default agent has no connector tools. Search queries are sent to EXA. Connectors that users add are not part of it. Models without tool support get no tools.

The default agent has no Documents or Calendar tools. A run that can read private documents or the calendar should not also be able to send queries to a third-party search service, because an instruction planted in what it reads could carry the data out (prompt injection). This limits what the model can fetch by itself, not what reaches it. An @-mentioned or attached document, the page the user is on and earlier tool results in the conversation are still part of a default run, which can search.

To give the default agent another built-in, add its key to `defaultAgentBuiltins` in `services/svc-agent-mgmt/internal/mcpconnector/toolset.go`.

The worker asks for the default agent under the agent ID `default`. Stored agent IDs are UUIDs, so no stored agent or public agent route answers to that name, and no credential is issued for it. The first resolution creates the user's built-in connector rows, as listing connectors does. If the gateway's catalog cannot be read, the user's existing `exa` row is still used. The gateway serves no tool it does not host.

## HTTP API

| Routes | Behavior |
| --- | --- |
| `/agents`, `/agents/{id}`, `/agents/{id}/duplicate` | CRUD and personal copies, including the connector links the caller can use. |
| `/skills`, `/skills/{id}`, `/skills/{id}/files` | Author, list, edit, and delete skills. The skill detail includes `skill_md`. The file download route returns a presigned URL. |
| `/skills/upload-url`, `/skills/confirm-upload` | Request a 30-minute presigned ZIP PUT, upload to S3, then confirm. ZIP validation checks paths, file types, sizes, and the root `SKILL.md` before making the skill available. |
| `/agents/{id}/skills`, `/agents/{id}/skills/{skill_id}`, `/agents/{id}/skills/bundle` | Manage skill attachments and resolve the files for a run. |
| `/mcp-connectors`, `/agents/{id}/connectors` | Manage definitions, probe or test servers, attach connectors with a tool allowlist, and connect with a static header or OAuth. |
| `/internal/agents/{id}/toolset` | Resolve connector metadata and connection prompts for a worker turn. `{id}` is an agent ID or `default`. Requires a signed platform identity with an acting user. |
| `/internal/mcp-gateway/agents/{id}/toolset`, `/internal/mcp-gateway/agents/{id}/connectors/{id}/credential` | Resolve upstream MCP connections and issue a connector credential to the gateway. Requires a gateway signature with an acting user. |
| `/models`, `/health` | Retrieve the model catalog and check service liveness. |

## Replacing SeaweedFS

1. List the configured Agent, Conversation, and Knowledge buckets, including in-progress multipart uploads. Audit keys for file and directory conflicts such as `foo` and `foo/bar`, path components over 255 bytes, and reserved or normalized path components. Resolve incompatible keys and their application references before copying. [Versity object-name mapping](https://github.com/versity/versitygw/wiki/POSIX-Backend#object-name-mapping)
2. Start Versity on a different port and a separate network with a new volume. Create the same bucket names, then copy objects through S3 with their keys and metadata, including `Content-Type`. For populated buckets, tools such as `rclone copy --metadata` and `rclone check --download` can copy and compare object contents. [rclone S3 documentation](https://rclone.org/s3/)
3. Pause new uploads and writes, including uploads using outstanding presigned URLs. Reconcile the final bucket inventory, then stop SeaweedFS and start `object-storage` with the prior public endpoint. Restart the storage clients with the new Compose configuration and verify presigned uploads, downloads, and browser preflight. Keep the SeaweedFS container and volume for rollback. Before switching back after new writes, reconcile those objects with SeaweedFS.

## Importing legacy Agent data

The sibling `llm-microservice` checkout is the reference. Its `docs/services/agent.md`, `docs/reference/interfaces.md`, `backends/agent-service`, and `backends/agent-worker` cover the service and worker contracts.

For a cutover rehearsal, use a fresh destination database and bucket.

1. Resolve the old application user, organization, and group IDs against `svc-identity` before importing. Preserve those IDs where possible. If they changed, prepare a mapping for agent and skill owners, connector owners, credential users, and shared scopes. Keep `skills.blob_prefix` aligned with the object keys.
2. Copy existing skill objects from the MinIO bucket to the Versity bucket with an S3-compatible copy tool. Preserve the full keys, including the `users/{user_id}/skills/{skill_id}/` prefix. In-progress ZIP uploads can be started again after cutover.
3. Import the legacy PostgreSQL rows for `agent_configs`, `skills`, `mcp_connectors`, `agent_skills`, `agent_mcp_connectors`, `mcp_oauth_clients`, and `mcp_credentials`. Import parent rows before links and credentials. Keep the legacy Fernet key if importing encrypted credentials. OAuth registrations must still match the configured callback URL. Start new OAuth flows at the new endpoint.
4. Verify privately owned and shared agents, presigned downloads, connector credentials, and worker toolset resolution against the rehearsal. Pause writes to the old service for the final data copy, then switch the gateway and worker to the new URL.

## Development

The service keeps one deployable HTTP API while separating its domain code into Go packages:

| Package | Owns |
| --- | --- |
| `internal/agent` | Agent CRUD, visibility, and duplication |
| `internal/skill` | Skill CRUD, upload/import, files, and agent-skill links |
| `internal/mcpconnector` | Connector CRUD, credentials, OAuth, probing, agent links, and worker toolsets |
| `internal/catalog` | Curated model catalog from a file or LiteLLM |
| `internal/app` | Dependency wiring and route composition |
| `internal/platform` | Shared HTTP/auth handling, access rules, PostgreSQL setup, and common utilities |

Gin registers the HTTP routes. Ent generates the query client from the Go schemas in `services/svc-agent-mgmt/internal/ent/schema/`. The embedded PostgreSQL schema still provisions the database and preserves the legacy table layout. After changing the Go schemas, regenerate the query client with Go 1.25.

```sh
go generate ./services/svc-agent-mgmt/internal/ent
```

## Verification

Run `go test ./...` and `go vet ./...` from the repository root. The Agent Service integration test uses PostgreSQL and S3 when the following variables point to disposable infrastructure.

- `AGENT_TEST_DATABASE_URL`
- `AGENT_TEST_S3_ENDPOINT` and `AGENT_TEST_S3_BUCKET`
- `AGENT_TEST_S3_ACCESS_KEY` and `AGENT_TEST_S3_SECRET_KEY`

The database user needs permission to create and drop its test schema. The test creates the disposable bucket if needed, applies CORS, and uses unique object prefixes.

```sh
go test -count=1 -run TestAgentHTTPAgainstPostgresAndS3 ./services/svc-agent-mgmt/internal/app
```
