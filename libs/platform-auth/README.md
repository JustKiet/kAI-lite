# Platform auth

Go services can use `NewTokenValidator` to verify Authelia RFC 9068 access tokens locally with cached RS256 keys. `NewServiceIdentity` mints and verifies the shared HMAC service credential. `NewHTTPResolver` resolves principal records over internal HTTP and caches successful lookups for the configured TTL. Use `DefaultPrincipalTTL` for the platform's 30-second default.

`Authenticator.Principal` resolves either the bearer subject or the acting user in a service credential. `Authenticator.TokenClaims` supports provisioning before a principal exists. `Authenticator.Service` guards internal routes. `MCPIdentity` requires a signed acting user for built-in tools. `CanSee`, `CanManage`, and `CanCreateInScope` implement resource scope policy.
