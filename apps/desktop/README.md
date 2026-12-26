# kAI Desktop app

This is the Vite and Tauri implementation of the kAI desktop app. The renderer is React on the [Astryx](https://github.com/meta/astryx) design system with the kAI theme in `src/theme`; `AGENTS.md` in this folder lists Astryx's conventions and CLI. See the [frontend specification](../../docs/frontend.md#astryx-rebuild) for feature scope, milestone status and the styling rules.

## Develop on Linux

Install Node 22.12 or newer, Rust via rustup, and the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/#linux), including WebKitGTK 4.1. From the repository root, run `make desktop-dev` to launch Vite and Tauri with the local stack's sign-in configuration. For renderer-only development, run these commands from `apps/desktop`.

```sh
npm ci
npm run dev
```

Vite listens at `http://127.0.0.1:5173`. Live sign-in uses the native app. The OIDC return listener uses `127.0.0.1:1420` by default.

## Connect a local stack

From the repository root, start the backend with `make up`, install browser trust with `make trust-browser`, and launch the app with `make desktop`. Open the generated `.local/accounts.json` privately to get the sign-in credentials. The launcher configures the native app's issuer and TLS trust from the same environment as Compose. See the [Identity runbook](../../docs/identity.md#local-setup) for certificate details.

| Native environment variable | Default |
| --- | --- |
| `OIDC_ISSUER` | `https://auth.kai.localhost:9000` with `make desktop`. A direct binary launch uses its compiled default `https://auth.kai.test:9000`. |
| `OIDC_CLIENT_ID` | `kai-desktop` |
| `OIDC_REDIRECT_URI` | `http://127.0.0.1:1420/callback`, exactly matching Authelia registration |
| `KAI_IDENTITY_URL` | `http://127.0.0.1:8003` |
| `KAI_DESKTOP_CA_CERT_FILE` | Optional path to a PEM CA certificate for the native OIDC client |
| `KAI_CONNECTOR_RETURN_URI` | `http://localhost:1420/connector-oauth`. Its origin must match Agent Management's configured `OAUTH_RETURN_ORIGINS`. |

Export overrides from your shell before launching the app. Install or trust the CA separately in the browser used for sign-in. Chat, Conversation, Agent Management, and Knowledge use local ports 8000, 8001, 8002, and 8004. The [Tauri capability](src-tauri/capabilities/default.json) scopes these calls to public routes.

`make up` includes the [Knowledge Compose overlay](../../services/svc-knowledge/README.md#run-in-compose) for document search and attachment ingestion. Signed uploads and inline previews use the default local S3 gateway on port 8333 and the `knowledge`, `conversation-artifacts`, and `agent-skills` buckets. The desktop sends the signed content type for document uploads and waits for indexing before submitting chat. The Documents screen remembers recent upload IDs by account and polls those IDs. Preview rendering loads on demand. The app opens downloads in the system browser.

Connector OAuth uses the backend's public callback configured in [Agent Management](../../docs/agent.md#integrations). The backend redirects the browser to the desktop's loopback address after processing the provider response. Cancel closes the desktop listener. The provider page can still complete its outstanding grant, and Disconnect revokes the local connection when it exists.

The refresh credential lives in memory during the app session. Signing out clears the workspace and revokes the refresh credential when the provider offers a revocation endpoint.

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

The Chromium tests use a fixture at the Tauri IPC boundary and run the file workflow in both themes. For a platform smoke check, close the Vite server, launch `src-tauri/target/debug/kai-desktop`, sign in through Authelia, create a project chat, attach a file, send a turn, and open the saved file preview. With the Echo worker, the reply should contain the prompt. The Debian artifact is under `src-tauri/target/debug/bundle/deb/`.
