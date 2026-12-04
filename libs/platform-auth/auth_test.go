package platformauth

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type testHTTPTransport http.HandlerFunc

func (f testHTTPTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	recorder := httptest.NewRecorder()
	f(recorder, r)
	return recorder.Result(), nil
}

func TestAutheliaAccessToken(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	var reads atomic.Int32
	jwks := testHTTPTransport(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/jwks.json" {
			t.Errorf("unexpected JWKS path %q", r.URL.Path)
		}
		reads.Add(1)
		json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kid": "signing-key", "kty": "RSA", "alg": "RS256", "use": "sig",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
		}}})
	})
	issuer := "https://auth.kai.test:9000"
	validator, err := NewTokenValidator(issuer, "desktop", "kai-api", "")
	if err != nil {
		t.Fatal(err)
	}
	validator.client.Transport = jwks
	for _, test := range []struct {
		name   string
		change func(*jwt.Token, jwt.MapClaims)
		valid  bool
	}{
		{"access token", func(*jwt.Token, jwt.MapClaims) {}, true},
		{"wrong issuer", func(_ *jwt.Token, c jwt.MapClaims) { c["iss"] = issuer + "other" }, false},
		{"wrong audience", func(_ *jwt.Token, c jwt.MapClaims) { c["aud"] = "desktop" }, false},
		{"wrong client", func(_ *jwt.Token, c jwt.MapClaims) { c["client_id"] = "other" }, false},
		{"expired", func(_ *jwt.Token, c jwt.MapClaims) { c["exp"] = time.Now().Add(-time.Minute).Unix() }, false},
		{"missing expiration", func(_ *jwt.Token, c jwt.MapClaims) { delete(c, "exp") }, false},
		{"missing issued at", func(_ *jwt.Token, c jwt.MapClaims) { delete(c, "iat") }, false},
		{"missing token ID", func(_ *jwt.Token, c jwt.MapClaims) { delete(c, "jti") }, false},
		{"missing subject", func(_ *jwt.Token, c jwt.MapClaims) { delete(c, "sub") }, false},
		{"missing openid", func(_ *jwt.Token, c jwt.MapClaims) { c["scp"] = []string{"profile"} }, false},
		{"RFC 9068 scope", func(_ *jwt.Token, c jwt.MapClaims) { delete(c, "scp"); c["scope"] = "openid profile" }, true},
		{"ID token type", func(token *jwt.Token, _ jwt.MapClaims) { token.Header["typ"] = "JWT" }, false},
		{"delegated token", func(_ *jwt.Token, c jwt.MapClaims) { c["act"] = map[string]string{"sub": "other"} }, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			claims := jwt.MapClaims{"iss": issuer, "aud": []string{"kai-api"}, "sub": "1", "exp": time.Now().Add(time.Minute).Unix(),
				"iat": time.Now().Unix(), "jti": "access-id", "client_id": "desktop", "scp": []string{"openid", "profile"}}
			token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
			token.Header["kid"] = "signing-key"
			token.Header["typ"] = "at+jwt"
			test.change(token, claims)
			raw, err := token.SignedString(key)
			if err != nil {
				t.Fatal(err)
			}
			got, err := validator.Validate(t.Context(), raw)
			if (err == nil) != test.valid || (test.valid && got.Subject != "1") {
				t.Fatalf("validation error = %v, subject = %q", err, got.Subject)
			}
		})
	}
	if reads.Load() != 1 {
		t.Fatalf("JWKS reads = %d", reads.Load())
	}
}

func TestServiceIdentityAndPrincipalCache(t *testing.T) {
	signer, err := NewServiceIdentity("agent-worker", "0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	raw := signer.Mint("example-user")
	claims, err := signer.Verify(raw)
	if err != nil || claims.UserID == nil || *claims.UserID != "example-user" {
		t.Fatalf("invalid service claims: %v, %v", claims, err)
	}
	if _, err := signer.Verify(raw + "x"); err == nil {
		t.Fatal("accepted altered credential")
	}
	expired := []byte(`{"exp":1,"iat":0,"sub":"example-user","svc":"agent-worker"}`)
	if _, err := signer.Verify(base64.RawURLEncoding.EncodeToString(expired) + "." +
		base64.RawURLEncoding.EncodeToString(signer.sign(expired))); err == nil {
		t.Fatal("accepted expired credential")
	}

	var reads atomic.Int32
	identity := testHTTPTransport(func(w http.ResponseWriter, r *http.Request) {
		if _, err := signer.Verify(r.Header.Get(IdentityHeader)); err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		reads.Add(1)
		if r.URL.Path == "/internal/principals/inactive" {
			w.WriteHeader(http.StatusGone)
			return
		}
		json.NewEncoder(w).Encode(PrincipalRecord{UserID: "example-user", Groups: []GroupMembership{{GroupID: "team", Role: Member}}})
	})
	resolver, err := NewHTTPResolver("http://identity.example", signer, DefaultPrincipalTTL)
	if err != nil {
		t.Fatal(err)
	}
	resolver.client.Transport = identity
	first, err := resolver.ByUserID(t.Context(), "example-user")
	if err != nil {
		t.Fatal(err)
	}
	first.Groups[0].Role = GroupAdmin
	second, err := resolver.ByUserID(t.Context(), "example-user")
	if err != nil || second.Groups[0].Role != Member || reads.Load() != 1 {
		t.Fatalf("cached principal = %v, reads = %d, error = %v", second, reads.Load(), err)
	}
	for range 2 {
		if _, err := resolver.ByUserID(t.Context(), "inactive"); !errors.Is(err, ErrDeactivated) {
			t.Fatal(err)
		}
	}
	if reads.Load() != 3 {
		t.Fatal("deactivated results were cached")
	}

	a := Authenticator{Identity: signer, Resolver: resolver}
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set(IdentityHeader, raw)
	if p, err := a.Principal(req); err != nil || p.Via != "service" {
		t.Fatalf("principal = %v, error = %v", p, err)
	}
	req.Header.Set("Authorization", "Bearer")
	if _, err := a.Principal(req); !errors.Is(err, ErrUnauthenticated) {
		t.Fatal("malformed Authorization fell back to the service identity")
	}
	mcp := a.MCPIdentity(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if id, ok := MCPUserID(r.Context()); !ok || id != "example-user" {
			t.Errorf("unexpected MCP user: %s", id)
		}
		w.WriteHeader(204)
	}))
	recorder := httptest.NewRecorder()
	mcp.ServeHTTP(recorder, req.WithContext(context.Background()))
	if recorder.Code != 204 {
		t.Fatalf("MCP status = %d", recorder.Code)
	}
}
