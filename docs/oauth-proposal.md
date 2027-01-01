# kAI-owned OAuth for MCP tools

**Status** — Per-user Google Sheets access is implemented behind opt-in configuration. Live Google authorization and packaged macOS and Windows acceptance are pending. The broader credential lifecycle below remains the target design.

## Decision

Keep sign-in in Identity. Give Agent Management responsibility for linking external accounts and using their credentials. Keep the MCP gateway as the worker's only tool entry point. Add a small Google Sheets adapter inside Agent Management behind a signed, typed operation. The backend that decrypts a credential can then call Google directly. The gateway, worker and model never receive Google credentials. A user who selects Composio at confirmation authorizes sharing an access token for each read.

The principal trade-off is maintaining a small amount of Google-specific code. In exchange, kAI controls account selection, refresh, revocation and which requests can use a token. Reuse PostgreSQL, OpenBao and the current services. Leave existing Calendar, Documents, custom MCP and sign-in flows intact.

| Execution route | Who receives provider credentials | When to use |
| --- | --- | --- |
| kAI calls Google directly | kAI and Google | Pilot and sensitive Google data |
| kAI calls Composio with a per-call credential | Composio also sees the access token, arguments and results | Optional, selected at account confirmation |
| Composio connected account with our OAuth client | Composio handles the OAuth client secret and delegated credentials | Other integrations where we accept that custody |

[Composio custom auth parameters](https://docs.composio.dev/docs/auth-configuration/custom-auth-params) document per-call credentials for direct tool execution. Do not assume the hosted MCP session accepts this mechanism. It would require a separate server-side adapter. [Custom OAuth apps](https://docs.composio.dev/docs/authentication/custom-app-vs-managed-app) give us control of app registration. [Composio platform limits](https://docs.composio.dev/reference/rate-limits) still apply when Composio executes tools. Google project and user quotas still apply to direct calls.

## Connecting Google Sheets

For one workstation follow [Connect a Google Sheet locally](sheets-local.md). The exact loopback callback works without an HTTPS ingress.

Follow the [Sheets setup and production release checks](sheets-rollout.md) for DNS, private delivery, acceptance, and rollback.

Operators configure one Google web client and a Fernet key ring. Each signed-in user confirms their own Google account. The Agent Management service resolves the acting user’s personal connector on every discovery and invocation, even when a shared agent references another member’s attachment. The selected document, optional tab and range come from the tool request. An attached agent can read from any spreadsheet accessible to the connected user. Disconnect disables new reads for that user and starts revocation.

Run `go test ./...` and `go vet ./...` from the repository root. Set `SHEETS_TEST_DATABASE_URL` to a disposable PostgreSQL URL to enable the [fake Google integration test](../services/svc-agent-mgmt/internal/mcpconnector/sheets_test.go). It creates and removes an isolated schema. Run the gateway and worker pytest suites in their respective service environments. Run `npm test`, `npx tsc --noEmit` and the Rust tests from Desktop. On each OS, use a disposable login profile for `cargo test -- --ignored vault::tests` in `src-tauri`.

## Authentication and authorization

| Question | Authority | Enforcement |
| --- | --- | --- |
| Who signed in? | Identity and the configured issuer | Validate the API access token at ingress and resolve the stable kAI user ID |
| Which service sent the request? | Existing internal signing contracts | Verify the signed acting identity and authorized service caller. Require gateway-specific authentication for the new operation |
| Can this user use this agent and tool? | kAI membership, consent, agent access and attachment policy | Filter discovery and recheck current permissions at invocation |
| Which external account may be used? | User-confirmed account link | Select an active connection owned by the acting user for this connector and workspace context |
| Can this action touch this resource? | Server-side operation policy and provider grant | Require an allowed operation, allowed arguments, adequate granted scopes and provider access |

Google Cloud IAM controls who administers the project. Register a separate web OAuth client in [Google Auth Platform](https://developers.google.com/workspace/guides/create-credentials) with an exact HTTPS callback. Keep the dedicated Desktop login client separate. A Google login never implicitly grants Sheets access. GitHub and other providers require their own grants.

### Sign in

Preserve [hosted Google login](../services/svc-identity/GOOGLE.md) and standalone Authelia. In hosted mode Identity verifies the Google ID token and issues a kAI access JWT valid for 15 minutes and a rotating, single-use refresh token with a 30-day absolute lifetime. Validate the configured issuer, audience, allowed algorithm, signature, expiry and applicable time claims. Never accept a Google ID token as a kAI API bearer. Use the internal user ID, never an email or model argument, as the owner key.

### Link an external account

1. A signed-in user selects **Connect Google Sheets**. Agent Management loads a fixed provider definition, checks access and creates a short-lived pending link. Bind random single-use state to the initiating user, client session, provider, connector, exact callback and scope set. Store a state digest, encrypted PKCE verifier and expiry of at most ten minutes. Allow only registered return destinations.
2. Open Google's consent page in the system browser using authorization code and S256 PKCE. Request offline access only for persistent connections. For account identification request OpenID and verify the returned ID token including nonce, issuer, audience, signature and expiry. Use verified issuer and subject for the linked account. Allow a different Google account from the login account with explicit confirmation.
3. On callback, atomically consume valid state, verify provider binding and exchange the code server-side. Suppress callback query logs. Keep the result pending until the original authenticated client confirms the displayed account through a short-lived link handle. Reject stale, replayed or mismatched confirmations. Discard abandoned pending grants and revoke them where safe.
4. Record actual granted scopes. Activate only if the required scopes were granted. If persistent access needs a missing refresh token, request reconnection. Never replace another account's grant silently. Return connection status and a masked label to Desktop.

Reuse the [existing OAuth flow primitives](../services/svc-agent-mgmt/internal/mcpconnector/oauth.go) for PKCE, expiry, single-use state and refresh serialization. Add a registered Google provider flow. The current remote MCP discovery and registration path targets MCP servers. See [Google's web flow](https://developers.google.com/identity/protocols/oauth2/web-server) and [OAuth security best practice](https://www.rfc-editor.org/rfc/rfc9700.html).

### Execute one tool

```mermaid
sequenceDiagram
    participant W as Worker
    participant G as MCP gateway
    participant A as Agent Management
    participant DB as PostgreSQL
    participant P as Google
    W->>G: Signed acting identity, agent, sheets_read_range
    G->>A: Resolve current agent toolset
    A-->>G: Permitted tools and connection status
    G->>G: Check attachment and validate arguments
    G->>A: Signed read request bound to user, agent and body
    A->>A: Recheck policy and resource selection
    A->>DB: Load acting user's encrypted grant
    opt Access token near expiry
        A->>P: Refresh with provider credential
        A->>DB: Atomically persist updated grant
    end
    A->>P: Read approved range with access token
    P-->>A: Values
    A-->>G: Bounded, filtered result
    G-->>W: Tool result
```

Proposed internal route — `POST /internal/mcp-gateway/agents/{agent}/connectors/{connector}/sheets/read-range`. Parse a Google Sheets link or document ID and an optional tab server-side. Bound each read to 500 cells. Reject arbitrary URLs, extra fields, headers, credentials, owner IDs, cross-tab ranges and excessive output. Send credentials only to fixed HTTPS provider endpoints. Block redirects to other origins. Use authenticated encrypted transport across trust boundaries.

The gateway must enforce an explicit tool allowlist on both list and call. Agent Management must independently verify the signed caller, request freshness, method, path, acting user, agent, connector and body integrity, then reload the same access policy used for toolset resolution. Add missing signature bindings for this route. Reject replays. Keep this connector out of the existing generic credential endpoint. Return no credential header to the gateway.

Deny by default on missing policy, revoked consent, inactive account, stale membership, missing scope or unavailable authorization dependencies. Keep the default agent unchanged. For the pilot use a dedicated agent without outbound search, messaging or generic execution tools. Treat returned cells as untrusted content. Before adding writes require user approval bound to the precise operation, account, resource and arguments with expiry and one-time consumption.

## Credential storage

| Material | Storage and use |
| --- | --- |
| Google sign-in ID token and OAuth authorization code | Transient verification or exchange only. Discard after use |
| kAI access JWT | Client memory until expiry. Keep out of persistent web storage, chat and tool arguments |
| kAI refresh token | [Desktop OS keyring](../apps/desktop/README.md) with memory-only fallback. Hosted Identity stores a digest. Replace rotated tokens atomically |
| Provider refresh token or user-supplied upstream API key | Authenticated encryption in Agent Management PostgreSQL. Decrypt only inside the authorized operation. A digest alone cannot support outbound use |
| Provider access token, opaque or JWT | Treat as a bearer secret. Cache briefly in process, bounded by expiry and grant version. Encrypt if persisted. Never use its claims for kAI authorization |
| API key issued by kAI for inbound verification, if introduced | Show once, store a lookup ID and keyed digest of a high-entropy secret. Scope, expire and revoke independently |
| OAuth client secret, encryption keys and optional Composio project key | Separate service-scoped OpenBao KV v2 records. Deliver only to the consuming workload. Keep Identity signing keys separate |

For user API keys, accept input only in an authenticated TLS settings flow, mask immediately and never return the stored value. Support replacement and deletion. Never ask for a key in chat. Keep provider secrets out of prompts, traces, browser redirects, URLs, analytics, crash reports and error bodies.

### Desktop credential storage across operating systems

**Required for release on macOS, Windows and Linux.** The Rust [Vault](../apps/desktop/src-tauri/src/vault.rs) provides one load, save and forget interface. The backend and its [Cargo dependencies](../apps/desktop/src-tauri/Cargo.toml) are selected per target. Report missing entries separately from locked, unavailable or failed storage.

| Desktop target | Required persistent store | Implementation requirements |
| --- | --- | --- |
| macOS | [Keychain Services](https://developer.apple.com/documentation/security/keychain-services) | Use a generic password item in the user's Keychain. Disable synchronization and verify access after a signed app upgrade. |
| Windows | [Credential Manager](https://learn.microsoft.com/en-us/windows/win32/api/wincred/ns-wincred-credentialw) | Use a generic credential for the current user with local-machine persistence. Check the serialized size before writing. Never truncate an oversized credential. |
| Linux | Secret Service through GNOME Keyring or KWallet | Preserve existing item attributes and serialized records so upgrades retain sign-in. |

Keep one remembered account per backend and client under the current OS user. Use a stable kAI namespace and deployment identifier. Replace the prior account on account switch. Keep the refresh token inside native Rust and the OS store. The webview receives only the session information it needs. Never persist access JWTs, provider grants or API keys on Desktop.

Serialize refresh and replacement. If storage is locked, denied, unavailable or cannot save the rotated credential, keep the session in memory and tell the user that restarting may require sign-in. Never fall back to files or web storage. Do not retry a consumed refresh token. On sign-out clear memory, revoke the session and remove the stored token. Preserve only the account hint until the user chooses to forget the account. Surface any failed cleanup and offer retry.

**Acceptance on each OS** — Run the same native vault tests with synthetic credentials in an isolated namespace on each platform. Verify restart and refresh, rotation, account replacement, deployment isolation, locked or denied storage, failed writes, logout and full removal. Verify the packaged build still reads its own entry after upgrade. Include an oversized Windows record and an existing Linux entry. A mock-only test run cannot establish native persistence.

### Data and keys

Extend Agent Management's credential model for the new provider. Start with one active account per user and connector. Persist owner, connector, provider, verified account subject, granted scopes, expiry, status, grant version, encryption key version and ciphertext. Enforce ownership and uniqueness in the database. A shared connector definition must never share its owner's credentials.

Existing [connector encryption](../services/svc-agent-mgmt/internal/mcpconnector/connectors.go) uses Fernet with one configured key. For the new records reuse the established library with a dedicated versioned key ring. Include owner, provider, connector, account, record ID and credential type inside the authenticated payload and compare them to the expected context after decryption. Reject mismatches. Keep lookup metadata minimal and protect database backups separately.

Proposed OpenBao records are `kv/kai/local/svc-agent-mgmt/google-oauth` and `kv/kai/local/svc-agent-mgmt/provider-keys`. Grant the workload read access only to the corresponding exact KV v2 data paths. Follow the [homelab delivery contract](homelab.md) for a private tmpfs-backed, read-only flat JSON file at `/run/kai.json`, mode 0400, Go UID 65532. Declare the new configuration keys in the service contract before rollout. No repository secrets or local fallback files.

The private operator owns secret delivery, rotation and revocation. Write with the newest key, read by stored version, re-encrypt in batches, verify counts and rehearse restore before retiring old keys according to backup retention. Missing keys disable the affected integration. Database encryption limits damage from a database-only leak. A compromised Agent Management process can still use active credentials.

## Lifecycle and failure handling

- Serialize refresh per grant across replicas. Recheck status and version after locking. Save a replacement refresh token and expiry atomically, retaining the previous refresh token if the provider omits a replacement. Never let an in-flight refresh reactivate a disconnected grant.
- On invalid grant, mark reconnect required. Bound timeouts and honor rate-limit backoff. Retry a failed read at most once after refresh. Never blindly replay a write.
- **Sign out** revokes the kAI refresh session. Existing access JWTs retain their expiry. **Disconnect** immediately blocks new local calls, clears caches and attempts provider revocation. Keep failed revocations disabled with bounded retries and a visible warning, then erase credentials. Warn before revoking grants that may affect other clients. For external API keys, explain that upstream rotation may be necessary.
- Removing an attachment blocks that agent only. On account deletion revoke and purge linked credentials. Already dispatched requests may complete. Audit allow and deny outcomes, link, refresh, disconnect and rotation using IDs, action, time, reason code and correlation ID. Exclude tokens, codes, raw arguments, sheet contents and provider response bodies.

## Pilot and acceptance

Use a dedicated test account containing only synthetic data. Google's [Sheets scopes](https://developers.google.com/workspace/sheets/api/scopes) classify `spreadsheets.readonly` as sensitive and permit reading all accessible spreadsheets. There is no per-file allowlist. Only attach the connector to trusted agents. Review verification requirements before expanding the audience. Evaluate file-specific authorization separately because `drive.file` also grants write capabilities.

1. Implement the account flow, encrypted persistence and provider adapter using a fake provider and disposable database. Verify expired and replayed state, wrong issuer, wrong account confirmation, missing scopes, credential substitution, concurrent refresh, key rotation and restore.
2. Register the gated built-in and Desktop connect/disconnect controls. Test two users on the same agent, forged routing fields, direct invocation of hidden tools, removed attachments, revoked membership, blocked ranges and provider downtime. Verify no credential reaches the gateway, model, logs or traces. Run Go tests and vet, gateway and worker suites, and Desktop checks.
3. After private client registration and scoped secret delivery, verify one authorized synthetic read, one denied cross-user read, refresh and disconnect. Confirm unrelated connectors still work. Compare latency and provider request counts for direct and Composio execution.

**Rollback** — Disable the built-in, deny new calls and pending links, invalidate caches, revoke pilot grants and remove pilot-only secret access after cleanup. Preserve existing login clients, connector rows and Calendar data.
