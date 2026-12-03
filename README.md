# kAI Desktop

A lightweight reimplementation of the kAI platform. The first service, `svc-identity`, uses Authentik for OIDC sign-in and owns application users, workspace access, and consent.

- [Run the identity stack and configure Authentik](docs/identity.md)
- [Services](services/README.md)
- [Shared Go platform auth library](libs/platform-auth)

Run `make test` with Go 1.25 or later.
