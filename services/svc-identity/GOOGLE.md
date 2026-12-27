# Hosted Google login

All Go API validators use the same values. Preserve the exact HTTPS issuer stored in
`identity_issuer.issuer` on an existing database. The example uses the repository default.
Identity verifies its own signatures locally and ignores `OIDC_JWKS_URL` in Google mode.
Other services must reach the public
key endpoint over a trusted network. Use HTTPS across trust boundaries.

```dotenv
OIDC_ISSUER=https://auth.kai.test:9000
OIDC_CLIENT_ID=kai-desktop
OIDC_AUDIENCE=kai-api
OIDC_JWKS_URL=http://svc-identity:8003/auth/jwks
```

## Identity only

- `GOOGLE_CLIENT_ID` is the desktop OAuth client ID. Allow outbound HTTPS to
  `www.googleapis.com/oauth2/v3/certs`. No Google client secret is required.
- `KAI_SESSION_PRIVATE_KEY` is a persistent unencrypted RSA private key in
  PKCS#1 or PKCS#8 PEM format with real newlines, 2048–8192 bits. Supply it
  privately to identity only. All replicas must share it. Only one key is
  published at a time. Changing keys invalidates old access tokens after JWKS caches expire.
- Retain `DATABASE_URL` and `INTERNAL_SIGNING_KEY` (at least 32 bytes).
  Schema version 2 adds Google links and hashed refresh sessions on startup.
  Older binaries that only understand version 1 cannot reopen the upgraded schema.
- For a fresh organization set `INITIAL_ORG_NAME`, `INITIAL_ORG_SLUG` and
  `INITIAL_ORG_ADMIN_EMAIL`. A bootstrap login returns HTTP 503 until the
  organization exists. Remove the bootstrap email after enrollment.
  Subsequent users need a pending email invitation. Email enrollment requires
  verified Gmail or Google Workspace ownership, following
  [Google's verification guidance](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).
- Leave all four Google/session variables (client ID, private key and the two
  linking options below) unset for legacy access token validation.

## Link an existing user

Choose one method. Linking preserves the local user ID, subject, display name and groups.
A matching email by itself cannot claim an existing account.

Each Google sign-in then sets the username and email to the Google address, if Google is
authoritative for it and no other account holds it. The display name is only filled when empty.
Token refresh doesn't contact Google, so changes appear at the next Google sign-in.

1. After independently verifying account ownership, set
   `GOOGLE_USER_LINKS='{"123456789012345678901":"<existing users.id>"}'`.
   Use the signed Google ID token's verified sub as the JSON key. The value
   is the kAI user ID. Duplicate subjects, duplicate user IDs and surrounding
   whitespace in either identifier fail startup. Remove the mapping and reload
   configuration after successful exchange. The one-to-one link persists.
2. During migration only, set `GOOGLE_LINK_JWKS_URL` to the trusted old
   provider's JWKS URL. Send the current user's old access token in
   `Authorization: Bearer <token>` on the Google exchange. The old issuer,
   client ID and audience must match the settings above. Remove this setting
   after migration. Never send this header for ordinary sign-in.

## Client contract

Send JSON to `POST /auth/google` with `{"id_token":"..."}` or to
`POST /auth/refresh` with `{"refresh_token":"..."}`. Both return
`{"access_token":"...","refresh_token":"...","expires_in":900}`.
Use the kAI access token as the API bearer. Serialize refresh requests and
replace both tokens together. Refresh is single-use with an absolute 30-day
lifetime from exchange. Sign in again if the rotated token is lost.

On sign-out send the current refresh token to `POST /auth/logout` using the
same JSON body as refresh. The server deletes its digest and returns 204.
Already-issued access tokens retain their original expiry.
