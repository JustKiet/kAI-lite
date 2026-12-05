# Calendar Service

`svc-calendar` is the Go port of the Python Calendar Service. Gin serves the desktop and internal Calendar APIs. Ent reads and writes the PostgreSQL tables. Calendars, events, and attendees are private to their application user. Provider accounts store Fernet-encrypted credentials. The built-in Personal calendar uses local storage.

## Run locally

1. Complete [Identity setup](identity.md). Add `CALENDAR_DB_PASSWORD` and `CALENDAR_ENCRYPTION_KEY` to your local environment using [.env.example](../.env.example). Generate a database password with `openssl rand -hex 32`. For a fresh database, generate a Fernet key with `openssl rand -base64 32 | tr '+/' '-_'`.
2. Start the calendar overlay and check health.

   ```sh
   docker compose -f compose.yaml -f compose.calendar.yaml up -d --build
   curl -fsS http://127.0.0.1:8005/health
   ```

The overlay provisions a dedicated `calendar` database and role on the shared PostgreSQL instance. `CALENDAR_PORT` sets the published loopback port. When running with `make svc-calendar`, set `DATABASE_URL`, the platform's OIDC settings and `INTERNAL_SIGNING_KEY`. `CALENDAR_ADDR` defaults to `:8005` and `IDENTITY_SERVICE_URL` defaults to `http://localhost:8003`.

Forward `/calendar/*` to the service for desktop clients. The REST API accepts Authelia access tokens or signed `X-Platform-Identity` credentials that resolve to an application user. On the service network, `/internal/calendar/*` accepts signed acting-user requests from `svc-mcp-gateway` using `MCP_GATEWAY_SIGNING_KEY`. Set `CALENDAR_SERVICE_URL=http://svc-calendar:8005` in the Agent Compose environment to enable the Calendar connector. The [MCP gateway](mcp-gateway.md) hosts the tools.

## REST and MCP contracts

| Routes | Behavior |
| --- | --- |
| `POST /calendar/setup` | Ensure the calling user has a local account and a primary Personal calendar. An optional `timezone` sets the IANA zone on the first creation. |
| `GET/POST /calendar/accounts`, `GET/PATCH/DELETE /calendar/accounts/{id}` | Manage provider accounts. Responses omit token values. |
| `GET/POST /calendar/calendars`, `GET/PATCH/DELETE /calendar/calendars/{id}` | Manage calendars. Filter the list by `account_id`. |
| `GET/POST /calendar/events`, `GET/PATCH/DELETE /calendar/events/{id}` | Manage events. The list requires `calendar_id` and accepts `start_after` and `end_before`. |
| `GET /calendar/events/unified` | Expand recurring events across visible calendars in the requested `start_after` and `end_before` window. |
| `GET/POST /calendar/events/{id}/attendees`, `PATCH/DELETE /calendar/events/{id}/attendees/{attendee_id}` | List, add, update, and remove attendees. POST takes an array. |
| `POST /calendar/events/{id}/modify-instance` and `cancel-instance` | Edit or cancel one occurrence using its `recurrence_original_start` as `original_start`. |
| `POST /calendar/events/{id}/split-series` and `delete-this-and-following` | Edit or remove a series from the occurrence passed as `split_at`. |

Timestamps carry UTC offsets. Each event stores its IANA timezone so recurring events keep their local start time across daylight saving changes. Use the exact `recurrence_original_start` returned by the unified view for scoped edits. A split retains the remaining count or ending date unless the replacement rule supplies its own bound. When a unified query expands beyond 50,000 results, request a smaller window.

The Calendar MCP exposes the legacy 13 tool names. `create_event` and `create_recurring_event` use the primary calendar when `calendar_id` is omitted. `create_recurring_event` accepts a raw RFC 5545 rule or frequency, interval, weekday, month day, and end parameters.

The gateway wraps list results and `add_attendees` in `{"result": [...]}` for MCP structured content. Calendar's internal API also supports default-calendar event creation, recurring event creation, and receipts for deletion, occurrence cancellation, and series truncation.

## Migrate the Python database

1. Restore a copy of the source calendar database at Alembic revision `0001_initial` and rehearse against the Go service. Keep the source `CALENDAR_ENCRYPTION_KEY` so the stored provider tokens remain readable. The startup SQL matches the legacy tables and can open the restored database with the existing columns, foreign keys, and indexes.
2. Verify that `provider_accounts.user_id` and any populated `event_attendees.user_id` values correspond to users in `svc-identity`. If identity IDs changed, map them to the new application user IDs and update the generated `local-{user_id}` provider account identifiers accordingly. Keep calendar, account, event, attendee, and exception IDs intact.
3. Stop writes to the Python service before taking the final backup. Restore the database, or point the Go process at the existing database with `DATABASE_URL`. When importing selected tables, load `provider_accounts`, `calendars`, `calendar_events` with masters before modified instances, then `event_attendees` and `recurrence_exceptions`.
4. Verify a restored event, a recurring series with a cancellation and an override, and a gateway tool call with a signed acting user. Configure the desktop Calendar route and `CALENDAR_SERVICE_URL` for the rollout.

## Develop and verify

```sh
GOTOOLCHAIN=go1.25.11 go generate ./services/svc-calendar/internal/ent
go test ./...
go vet ./...
```

Set `CALENDAR_TEST_DATABASE_URL` to a disposable PostgreSQL database to run the calendar integration test. The test creates and removes its own schema.

```sh
go test -count=1 -run TestCalendarAgainstPostgres ./services/svc-calendar/internal/calendar
```
