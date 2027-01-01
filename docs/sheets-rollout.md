# Google Sheets setup and production release checks

For a real read on your current machine, start with [Connect a Google Sheet locally](sheets-local.md). The following checklist covers a broader rollout.

**Release decision — synthetic data only.** Each person links their own Google account. An attached agent can read any sheet that account can access, up to 500 cells per request. A Google account different from the login account can be confirmed. An internal Google audience alone does not enforce which specific Google account is linked. Keep production disabled until the checks below pass.

## 1. Prepare a staging environment

Use separate staging and production Google Cloud projects, databases, OAuth clients, callbacks and encryption keys. Never clone live grants into staging. Google requires [separate test and production projects](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance).

- In kAI create a saved agent and attach Google Sheets. Use a shared agent to verify that two people using it receive only their own data.
- Use a dedicated Google test account with only synthetic data. Create a sheet with tab `Pilot` and distinctive values in A1:B2. Copy the spreadsheet ID between `/d/` and `/edit` in its URL. Use the tab name, not its numeric gid.
- Choose a stable HTTPS origin under a domain you control. The browser must reach the exact callback on the same backend that created the link. For a same-host staging proxy the upstream is `http://127.0.0.1:8002`. For a proxy inside the private service network it is `http://svc-agent-mgmt:8002`. Protect traffic crossing hosts with authenticated TLS.
- On the callback host allow only `GET /mcp-connectors/oauth/sheets/callback`. Forward the original query to the handler. Disable caching, query logging, trace URL capture and analytics for this route at every hop. Reject other paths and methods. Keep `/internal/*`, port 8006 and the database private. Never expose the entire Compose service. A GET with no parameters should return 400. Check that an unrelated path such as `/internal/builtins` is denied at the proxy. Use only dummy probes.
- The [Desktop HTTP client](../apps/desktop/src/platform/client.ts) currently calls loopback ports 8000–8005. Use a same-host test setup or existing authenticated private routing. For remote distribution, configure trusted HTTPS service origins throughout Desktop, including [Tauri HTTP permissions](../apps/desktop/src-tauri/capabilities/default.json), native sign-in and upload paths. Verify certificates and deny unexpected origins. Setting the callback alone does not change these URLs.

## 2. Configure Google

1. Enable **Google Sheets API** in the staging project. Restrict project and OAuth administration to the operator group. Google Cloud IAM controls administration. Each user grants data access separately.
2. In [Google Auth Platform](https://developers.google.com/workspace/guides/configure-oauth-consent) complete Branding, Audience and Data Access. Use **Internal** only for an organization-owned project limited to that Workspace or Cloud Identity organization. Check admin app controls. For personal Gmail or multiple organizations use **External** and add staging test users.
3. Request `openid`, `email` and `https://www.googleapis.com/auth/spreadsheets.readonly`. The [Sheets scope](https://developers.google.com/workspace/sheets/api/scopes) allows reading **all spreadsheets the account can access**. kAI validates the requested tab and cell count. A dedicated account with viewer access to a single file limits exposure.
4. Under [Clients](https://developers.google.com/workspace/guides/create-credentials) create a **Web application**. Register only the exact redirect for this environment, for example `https://oauth-staging.example.com/mcp-connectors/oauth/sheets/callback`. Match scheme, host, port, path and trailing slash exactly. Do not reuse the Desktop login, Calendar or operator clients. The Sheets flow uses `SHEETS_OAUTH.Callback` independently of `PUBLIC_BASE_URL`.
5. Before external public launch, prepare verified domains, homepage, privacy disclosures, scope justification and a demonstration of actual data use. Complete applicable [sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification). External Testing refresh tokens for these scopes [expire after seven days](https://developers.google.com/identity/protocols/oauth2#expiration). A successful staging sign-in proves no production approval.

## 3. Deliver configuration privately

The following are **partial, illustrative workload objects**. Preserve existing required fields. The [launcher](../infra/homelab/launch/main.go) accepts only a flat object of strings. The private renderer should JSON-encode each inner object once, then serialize the outer object. The placeholders cannot authenticate or decrypt.

Agent Management receives these two fields in `svc-agent-mgmt.json`.

```json
{
  "SHEETS_OAUTH": "{\"ClientID\":\"<web-client-id>\",\"ClientSecret\":\"<private-client-secret>\",\"Callback\":\"https://oauth-staging.example.com/mcp-connectors/oauth/sheets/callback\",\"KeyID\":\"v1\"}",
  "SHEETS_KEYS": "{\"v1\":\"<independent-fernet-key>\"}"
}
```

The gateway receives one additional field in `svc-mcp-gateway.json`.

```json
{
  "SHEETS_ENABLED": "true"
}
```

For the homelab, proposed OpenBao KV v2 records are `kv/kai/local/svc-agent-mgmt/google-oauth` and `kv/kai/local/svc-agent-mgmt/provider-keys`. Grant only the Agent Management delivery identity read access to those exact data paths. Use separate records and identities for other environments. Generate an independent random 32-byte Fernet key encoded as URL-safe base64 using the private secret manager. Keep keys distinct from MCP and identity keys. Keep the enable flag separate from credentials.

Follow the [runtime contract](homelab.md). Each workload gets only its own read-only file at `/run/kai.json` from private tmpfs, mode 0400, UID 65532 for Agent Management and 10001 for the gateway. The private operator owns delivery, rotation, revocation and container recreation. Do not write secrets into repository files, shell commands or tickets.

Deploy the new Agent Management build first against a backed-up database. Startup applies the additive [schema](../services/svc-agent-mgmt/internal/platform/database/schema.sql). Confirm the two tables exist and the service did not report a disabled connector. Then recreate the gateway with its flag enabled. Process health alone does not establish that Sheets is enabled.

## 4. Prove the integration

1. In Desktop open **Connectors → Google Sheets → Connect**. Complete consent in the browser. In the initiating view choose **Check connection**, check the masked account, then confirm. Abandon or disconnect an unexpected account. A lost handle requires a new link after cancellation or expiry.
2. Attach only `read_range` to the configured agent. Invoke `sheets_read_range` with `{"sheet":"<document-id>","tab":"Pilot","range":"A1:B2"}`. Verify the known synthetic values. Check that the default agent and a user without a grant cannot list or invoke this tool.
3. Reject `A1:K51`, `Other!A1:B2`, extra owner fields, a detached connector and a replayed signed call. Verify zero Google reads for each denial. Verify refresh after access-token expiry, restart and reconnect. Confirm gateway, worker and model inputs contain no provider credentials. Inspect redacted telemetry for accidental cell contents.
4. Disconnect and verify immediate local denial. Confirm Google revocation independently. The current cleanup job retries every minute for up to an hour and can then erase its local record. Local absence alone cannot prove remote revocation.

## 5. Production release gates

| Owner | Evidence required before live data |
| --- | --- |
| Product and privacy | Document which model providers, chat history, operators and backups can receive cells. Approve the intended use, consent, retention and deletion controls against the [Workspace user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy). Test prompt injection and downstream disclosure using synthetic values. |
| Identity and backend | Enforce the chosen Google account or organization policy using verified claims. Automate offboarding, consent withdrawal and purge. Review workspace-specific policies for shared agents. Test cross-user and cross-workspace denials, including after membership changes. |
| Platform security | Prove authenticated private transport and caller isolation. The current gateway signing key is shared with Calendar and Agent Management. Isolate gateway read authority before expanding the trust boundary. Verify ingress redaction and restrictive network policies. |
| Operations | Monitor link, refresh, denial, revocation backlog, latency and quota errors with sanitized reason codes. Alert on stuck revocations before local purge. Enforce per-user and project budgets and bounded jittered backoff for [Sheets quota errors](https://developers.google.com/workspace/sheets/api/limits). Load-test simultaneous calls and provider outages. |
| Recovery | Rehearse a restore in an isolated environment with provider egress blocked. Prove old grants cannot reactivate after restore. Rehearse key rollover, verify remaining key-version counts and retain backup keys under separate access control. Current writes rotate lazily. |
| Desktop | Pass native keyring tests, locked-store handling, account switches, sign-out, upgrades and end-to-end login on signed macOS and Windows packages and Linux. Cross-compilation alone is insufficient. |

## Rollback and incidents

For planned shutdown, detach the tool first, disconnect through Desktop while both services are available, and verify remote revocation. Then remove the gateway flag and OAuth settings, recreate affected workloads and verify unrelated connectors. Disconnect grants before replacing the callback or client ID. Retain decryption keys through the recovery window.

For suspected exposure, immediately block the signed read endpoint and provider egress as appropriate. Disable discovery, revoke at Google through a trusted independent channel and rotate affected credentials. Preserve sanitized evidence. Reconcile outstanding grants and confirm denial before restoring access. Disabling the gateway flag alone does not revoke a Google grant.
