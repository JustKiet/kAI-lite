# Identity

## Local setup

Authelia runs in one container with SQLite and a file-backed account list. PostgreSQL stores kAI users, memberships, invitations and consent.

1. Copy `.env.example` to `.env` in a fresh checkout. In an existing checkout, add the new settings to the local file. Set each of the six identity secret fields to its own value from `openssl rand -hex 32`.
2. Add `127.0.0.1 auth.kai.test` to your hosts file. Install mkcert and run the following from the repository root to create trusted local TLS and a separate OIDC signing key. [mkcert installation](https://github.com/FiloSottile/mkcert#installation)

   ```sh
   mkcert -install
   mkdir -p infra/identity/authelia/local
   (
     cd infra/identity/authelia/local
     umask 077
     mkcert -cert-file tls.crt -key-file tls.key auth.kai.test
     cp "$(mkcert -CAROOT)/rootCA.pem" ca.crt
     chmod 644 ca.crt
     openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out oidc.key
   )
   ```

3. Generate an Argon2id password hash with the following command. It prompts for the password.

   ```sh
   docker run --rm -it ghcr.io/authelia/authelia:4.39.28 authelia crypto hash generate argon2
   ```

   Create `infra/identity/authelia/local/users.yml` with the administrator account. Paste the generated digest as the password value. Keep usernames stable and assign each account a unique email you control.

   ```yaml
   users:
     kaiadmin:
       displayname: Kai Admin
       email: <your verified email address>
       password: '<paste the Argon2id digest>'
       groups: [org_admin]
   ```

4. Set `INITIAL_ORG_ADMIN_EMAIL` in `.env` to the same email address. This grants the first matching sign-in account the initial workspace administrator role. Run `docker compose up -d --build`. Check `curl -fsS http://localhost:8003/health` and open `https://auth.kai.test:9000/.well-known/openid-configuration`.
5. Configure the desktop or test client with issuer `https://auth.kai.test:9000`, public client ID `kai-desktop`, and the exact callback URL set in `OIDC_REDIRECT_URI`. Use authorization code with PKCE S256 and request `openid profile email groups offline_access`. Send the returned access token to `POST /me/sync` after sign-in and refresh. `GET /me` and `GET /me/scopes` return the application profile and workspace access.

The access token audience is `kai-api` by default. Go services verify the exact issuer and fetch its RS256 keys from `/jwks.json`. Set `OIDC_JWKS_URL` for a custom JWKS endpoint. Compose shares the browser-facing hostname through a network alias and mounts the local CA for Go. If you change `AUTHELIA_HOST`, update the hosts entry and TLS certificate. The default issuer follows `AUTHELIA_HOST` and `AUTHELIA_PORT`. For local Go development, set `DATABASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_AUDIENCE` and `INTERNAL_SIGNING_KEY`, then run `make svc-identity`. Keep `/internal/*` on the backend network and give its signing key only to trusted services.

[Authelia user database](https://www.authelia.com/configuration/first-factor/file/) · [Authelia OIDC clients](https://www.authelia.com/configuration/identity-providers/openid-connect/clients/)

## Account invitations

Add the user's sign-in account to `users.yml`, then invite its email from kAI. Identity trusts the email in the signed token because the operator controls the Authelia account file. On the next sync, a pending invitation matching that email applies its role and groups as manual memberships. A sign-in account without a pending invitation syncs with the default member role and any claim-derived groups. Add shared group names to `INITIAL_GROUPS` to seed the corresponding workspace groups.

The invitations endpoint reports `account_creation: false`. Send the workspace invitation without `create_account`. The legacy `account_setup_url` and `temporary_password` response fields are null. Manage sign-in credentials by updating the user file.

Workspace deactivation blocks Identity lookups and removes group memberships. Downstream services may have a principal cached for up to 30 seconds. To also block sign-in, set `disabled: true` for the Authelia account. Reactivating the workspace membership lets the next sync restore eligible claim-derived groups.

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

Org and group roles changed by workspace admins survive claim synchronization, as do explicit group removals. Consent records and display settings are independent. The [Agent Worker](../services/wkr-agent/README.md) requests context by kAI user ID using the shared signing key. Worker context includes timezone or location only when the user granted the corresponding category.

Identity binds each PostgreSQL database to one OIDC issuer. To keep an existing Authentik workspace's data, stop its containers and start Authelia in a separate Compose project by setting `COMPOSE_PROJECT_NAME=kai-authelia` in `.env`. This starts a fresh workspace and keeps the old project volumes. Carrying over existing users and application data requires a mapping from each old subject to its new Authelia subject. Back up the Authelia SQLite volume along with the Identity database to preserve that link on restores.

## Verification

`go test ./...` covers the shared auth contracts. To also run the HTTP and PostgreSQL integration test, set `IDENTITY_TEST_DATABASE_URL` to a disposable empty PostgreSQL database and rerun the command.

## Development

Gin registers the HTTP routes. Ent generates the PostgreSQL client from the Go schemas in `services/svc-identity/internal/ent/schema/`. Regenerate the client with the Go 1.25 toolchain after editing those definitions.

```sh
go generate ./services/svc-identity/internal/ent
```

The embedded SQL migration defines the database schema for fresh and existing deployments. Update the versioned SQL alongside any Ent schema change that affects storage. Principal lookup and bulk membership sync use PostgreSQL queries within the same transactions as Ent writes.
