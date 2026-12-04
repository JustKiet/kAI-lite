# Identity

## Local setup

Use Docker Compose and copy `.env.example` to `.env` in a fresh checkout. In an existing checkout, add the example keys to your local environment file. Generate an independent value with `openssl rand -hex 32` for each of the five secret settings. Hex keeps the identity database password safe to put directly in the local connection URL. Compose uses one PostgreSQL instance with separate databases and roles for Authentik and Identity.

1. Run `docker compose up -d postgres authentik authentik-worker`.
2. Open `http://localhost:9000/if/flow/initial-setup/` and set the Authentik administrator credentials.
3. Create an **OAuth2/OIDC** application with slug `kai-desktop`, client ID `kai-desktop`, client type **Public**, and strict redirect URIs for your desktop or test client. Use authorization code with PKCE S256. Set an access-token lifetime of about five minutes. Enable authorization code and refresh token grants. Keep the per-provider issuer, select an RSA signing key, leave encryption off, and enable **Include claims in id_token** so Authentik includes the profile claims in access tokens. The desktop should send the access token and request `openid profile email offline_access`.
4. Select **User ID** as the subject mode if using the account API. Use the same mode for the life of the deployment, since the subject owns the link between an Authentik account and its application user ID. The Go service defaults to the per-application JWKS path. Compose uses a private JWKS URL and still checks the exact browser-facing issuer, including its trailing slash.
5. Create an Authentik group named `org_admin` and add the initial workspace admin to it. The default `profile` scope mapping sends Authentik group names. Optionally use `INITIAL_ORG_ADMIN_EMAIL` instead, with an email verification flow that supplies a trusted `email_verified` claim. Authentik defaults that claim to false. Set `INITIAL_GROUPS` to comma-separated workspace group names to map additional Authentik groups.
6. Run `docker compose up -d --build svc-identity` and check `curl -fsS http://localhost:8003/health`. Call `POST /me/sync` with the Authentik access token after sign-in and refresh. `GET /me` and `GET /me/scopes` return the resulting profile and workspace access.

If you change the Authentik host port or application slug, update `AUTHENTIK_ISSUER` and, when changing the slug, `AUTHENTIK_JWKS_URL` too. Use HTTPS on external deployments and expose only the public API paths through your ingress. Keep `/internal/*` on the backend network and give its signing key only to trusted services. For local Go development, provide `DATABASE_URL`, `AUTHENTIK_ISSUER`, `AUTHENTIK_CLIENT_ID`, and `INTERNAL_SIGNING_KEY`, then run `make svc-identity`.

[Authentik Compose installation](https://docs.goauthentik.io/install-config/install/docker-compose/) · [Authentik OAuth2/OIDC provider](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/) · [Email verification](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/verify-email-address/) · [Provider property mappings](https://docs.goauthentik.io/add-secure-apps/providers/property-mappings/)

## Account invitations

An invitation without account creation applies to an existing Authentik account with a verified email. If the service created the account, the invitation is bound to its immutable Authentik subject. A pending invitation applies its role and groups as manual memberships on sync.

To enable `create_account: true`, set a recovery flow on the Authentik brand that serves the application. A link-only flow can use a password Prompt stage followed by a User Write stage set to **Never create users**. Bind the flow without an Identification stage so the Authentik recovery link supplies the account. If you use a separate self-service recovery flow that lets users identify an account, require email or another verification factor before changing its password. Use a dedicated Authentik service account and API token with permissions to view, add, change, and delete users and reset user passwords. The delete permission is used to clean up an account created by an invitation that fails to persist. Set `AUTHENTIK_API_TOKEN` and recreate the `svc-identity` container. For a new account the invitation response supplies `account_setup_url` once. Share that link with the invitee within 24 hours. Disable **Activate user on success** in any recovery email stage to keep IdP reactivation under administrator control. The legacy `temporary_password` field is null.

Workspace deactivation immediately blocks Identity lookups and removes group memberships. Downstream services may still have a principal cached for up to 30 seconds. With the API token configured, Identity also synchronizes the Authentik account's enabled state. If that update fails, the application state remains authoritative and the admin action can be retried. Reactivating a user lets the next sync restore eligible claim-derived groups.

[Authentik account and recovery flows](https://docs.goauthentik.io/users-sources/user/user_basic_operations/) · [Authentik Prompt stage](https://docs.goauthentik.io/add-secure-apps/flows-stages/stages/prompt/) · [Authentik User Write stage](https://docs.goauthentik.io/add-secure-apps/flows-stages/stages/user_write/) · [Authentik service accounts](https://docs.goauthentik.io/users-sources/user/account-types/service-accounts/)

## API and data

| Area | Paths |
| --- | --- |
| Health and sign-in sync | `GET /health`, `POST /me/sync` |
| Profile and scopes | `GET /me`, `PUT /me`, `GET /me/scopes` |
| Workspace | `GET/PATCH /org`, `GET/POST /org/groups`, `PATCH/DELETE /org/groups/{group_id}` |
| Members and invitations | `GET /org/members`, `PATCH/DELETE /org/members/{user_id}`, `POST /org/members/{user_id}/reactivate`, `GET/POST /org/invitations`, `DELETE /org/invitations/{invitation_id}` |
| Group membership | `GET/POST /org/groups/{group_id}/members`, `PATCH/DELETE /org/groups/{group_id}/members/{user_id}` |
| Consent and display settings | `POST /users/me/consent`, `GET/PUT/DELETE /users/me/preferences`, `GET/PATCH /users/me/settings` |
| Internal | `GET /internal/principals/by-sub/{sub}`, `GET /internal/principals/{user_id}`, `GET /internal/users/{user_id}/context` |

Internal endpoints require a signed `X-Platform-Identity` header. Principals expose the provider subject as `sub`. Public requests for users who have yet to sync return `401 SYNC_REQUIRED`. A deactivated principal returns `403 ACCOUNT_DEACTIVATED` publicly and `410` internally.

Org and group roles changed by workspace admins survive claim synchronization, as do explicit group removals. Consent records and display settings are independent. Worker context includes timezone or location only when the user granted the corresponding category.

The service migrates a fresh PostgreSQL database and binds it to its configured issuer on startup. This setup starts with a fresh workspace. An existing Keycloak deployment would need an explicit subject-to-user-ID migration to carry over its users and application data.

## Verification

`go test ./...` covers the shared auth contracts. To also run the HTTP and PostgreSQL integration test, set `IDENTITY_TEST_DATABASE_URL` to a disposable empty PostgreSQL database and rerun the command.

## Development

Gin registers the HTTP routes. Ent generates the PostgreSQL client from the Go schemas in `services/svc-identity/internal/ent/schema/`. Regenerate the client with the Go 1.25 toolchain after editing those definitions.

```sh
go generate ./services/svc-identity/internal/ent
```

The embedded SQL migration defines the database schema for fresh and existing deployments. Update the versioned SQL alongside any Ent schema change that affects storage. Principal lookup and bulk membership sync use PostgreSQL queries within the same transactions as Ent writes.
