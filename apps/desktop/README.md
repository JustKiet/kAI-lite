# kAI Desktop app

This is the Vite and Tauri implementation of the kAI desktop app. The renderer is React on the [Astryx](https://github.com/meta/astryx) design system with the kAI theme in `src/theme`; `AGENTS.md` in this folder lists Astryx's conventions and CLI. See the [frontend specification](../../docs/frontend.md#astryx-rebuild) for feature scope, milestone status and the styling rules.

## Develop on Linux

Install Node 22.12 or newer, Rust via rustup, and the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/#linux), including WebKitGTK 4.1. From the repository root, run `make desktop-dev` to launch Vite and Tauri with the local stack's sign-in configuration. For renderer-only development, run these commands from `apps/desktop`.

```sh
npm ci
npm run dev
```

Vite listens at `http://127.0.0.1:5173`. Live sign-in uses the native app. Google sign-in uses a temporary loopback listener on an available port at `127.0.0.1`.

## Connect a local stack

**Standalone Authelia** is the default when `GOOGLE_CLIENT_ID` is unset or blank. From the repository root run `make up`, `make trust-browser` and `make desktop`. See the [Identity runbook](../../docs/identity.md#local-setup) for account and browser trust setup.

**Google mode** — Export `GOOGLE_CLIENT_ID` for the native process before launching kAI Desktop. Export `GOOGLE_CLIENT_SECRET` if issued with the Desktop client. Keep it in the native environment and out of Vite. Use a Google Desktop OAuth client and configure Identity to accept its client ID as the audience. The browser returns a code to the native app, which exchanges it using PKCE. Connector authorization uses a separate callback.

In Google mode, Identity must verify the Google ID token and sync the account on `POST /auth/google` with `{"id_token":"…"}`. Renewal uses `POST /auth/refresh` with `{"refresh_token":"…"}`. Both return `access_token`, `refresh_token`, and positive integer `expires_in` seconds. The kAI bearer token must authorize `GET /me` and `GET /me/scopes`. Return 401 for invalid sessions and 403 for denied access. Sign-out clears the local session and requests refresh-token revocation at `POST /auth/logout`. An offline sign-out cannot revoke the server session. Only the kAI access token, profile and scopes cross into the webview.

| Native environment variable | Default |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Empty selects Authelia |
| `GOOGLE_CLIENT_SECRET` | Google Desktop client secret when supplied |
| `OIDC_ISSUER` | Authelia only, `https://auth.kai.localhost:9000` with `make desktop`, `https://auth.kai.test:9000` for direct launches |
| `OIDC_CLIENT_ID` | `kai-desktop` |
| `OIDC_REDIRECT_URI` | `http://127.0.0.1:1420/callback`, matching Authelia registration |
| `KAI_IDENTITY_URL` | `http://127.0.0.1:8003` |
| `KAI_DESKTOP_CA_CERT_FILE` | Optional path to a PEM CA certificate for the native HTTP client |
| `KAI_CONNECTOR_RETURN_URI` | `http://localhost:1420/connector-oauth`. Its origin must match Agent Management's configured `OAUTH_RETURN_ORIGINS`. |

Export overrides from your shell before launching the app. Chat, Conversation, Agent Management, and Knowledge use local ports 8000, 8001, 8002, and 8004. The [Tauri capability](src-tauri/capabilities/default.json) scopes these calls to public routes.

`make up` includes the [Knowledge Compose overlay](../../services/svc-knowledge/README.md#run-in-compose) for document search and attachment ingestion. Signed uploads and inline previews use the default local S3 gateway on port 8333 and the `knowledge`, `conversation-artifacts`, and `agent-skills` buckets. The [hosted stack](../../docs/homelab.md) uses `http://127.0.0.1:8334` with the `kai-knowledge`, `kai-conversation-artifacts`, and `kai-agent-skills` buckets. The app rejects any other pairing of port and bucket. The desktop sends the signed content type for document uploads and waits for indexing before submitting chat. The Documents screen remembers recent upload IDs by account and polls those IDs. Preview rendering loads on demand. The app opens downloads in the system browser.

Connector OAuth uses the backend's public callback configured in [Agent Management](../../docs/agent.md#integrations). The backend redirects the browser to the desktop's loopback address after processing the provider response. Cancel closes the desktop listener. The provider page can still complete its outstanding grant, and Disconnect revokes the local connection when it exists.

The app keeps the refresh credential, the account's name and its email in macOS Keychain, Windows Credential Manager or Linux Secret Service (GNOME Keyring or KWallet), one entry per backend and client. After a restart the sign-in screen offers to continue as that account, which renews the session without the browser. When the session has run out, the same button goes on to the browser with the account preselected. Each renewal replaces the stored credential. The credential never reaches the webview. Without a keyring, sign-in works but lasts only until the app closes.

Signing out clears the workspace, deletes the stored credential and revokes it when the provider offers a revocation endpoint. The name and email stay so the same account can be offered again. Choose **Forget account on this device** to remove those hints. If cleanup fails, unlock the store and retry. Windows records larger than 2,560 bytes stay in memory for the session. Provider grants remain in Agent Management. `cargo test -- --ignored` in `src-tauri` checks the store against the real keyring.

## Verify and package

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npx astryx doctor --built src
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri build -- --debug --bundles deb
```

The Chromium tests use a fixture at the Tauri IPC boundary and run the file workflow in both themes. For a platform smoke check, close the Vite server, launch `src-tauri/target/debug/kai-desktop`, sign in through the selected provider, create a project chat, attach a file, send a turn, and open the saved file preview. With the Echo worker, the reply should contain the prompt. The Debian artifact is under `src-tauri/target/debug/bundle/deb/`.
