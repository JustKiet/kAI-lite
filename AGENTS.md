# Working in kAI Desktop

## Repositories

- This checkout (`/workspace/Projects/kai/main`, formerly `/workspace/Coding/kai-desktop`) is the implementation workspace. Put code changes, tests, deployment files, and commits here.
- `/workspace/Coding/llm-microservice/` is the reference checkout. Read its docs and implementation to recover platform behavior. Treat it as read-only unless the user explicitly requests changes there. Keep its Git history and local credentials out of this repository.
- Machine monitoring lives in `~/Coding/observability-platform/`. Read that project's `AGENTS.md` before adding a Prometheus scrape job or Grafana dashboard. Kai services already appear in the machine resource dashboard by Compose project.
- The ignored `.legacy/` directory is retired. Use the sibling checkout for reference.

## Finding code

Use the Codebase Knowledge Graph (codebase-memory-mcp) first in both repositories. Start with `list_projects` and match the project to the repository path. In the usual workspace layout, the graph project names are `workspace-Projects-kai-main` and `workspace-Coding-llm-microservice`. If the checkout is missing from the graph or its index is stale, run `index_repository` for that checkout.

1. Use `search_graph` to locate symbols and routes.
2. Use `trace_path` to follow callers and dependencies.
3. Use `get_code_snippet` for the source of a specific symbol.
4. Use `query_graph` for multi-hop relationships and `get_architecture` for an overview.

Use `search_code` or `rg` for literals, configuration, Markdown, and gaps in graph coverage. Verify behavior against the source when graph results are incomplete.

## Where to start

- Start identity work with [this repo's identity runbook](docs/identity.md), the service under `services/svc-identity/`, and the reusable Go auth package under `libs/platform-auth/`. Use `svc-<domain>` for service directory and Compose service names.
- In the reference checkout, start with `docs/services/identity.md`, `docs/workflows/identity.md`, `docs/reference/interfaces.md`, and `docs/security/README.md`. Check `backends/identity-service/` and `libs/platform-auth/` for behavior beyond the docs. The reference's `docs/backend/resource-usage.md` contains the old stack's measured baseline.
- The current stack uses Authelia for OIDC with accounts provisioned in its local user file. Workspace invitations grant roles and groups when an account signs in and syncs. The Go service owns application user IDs, membership, invitations, and consent. Preserve explicit role changes and group exclusions across token sync, consent filtering in worker context, and the signed `X-Platform-Identity` contract on internal routes.
- Run `go test ./...` and `go vet ./...` from this repository root. To exercise the service against PostgreSQL, set `IDENTITY_TEST_DATABASE_URL` to a disposable PostgreSQL database. The integration test creates and removes its own schema.
- Use `.env.example` when documenting configuration. Keep live `.env` values, signing keys, tokens, and passwords out of commits and command output.
