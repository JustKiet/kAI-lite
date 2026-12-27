package identity

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
)

func sessionConfig(t *testing.T) SessionConfig {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	return SessionConfig{Issuer: "https://auth.kai.test:9000", ClientID: "desktop", Audience: "kai-api", GoogleClientID: "client.apps.googleusercontent.com",
		PrivateKey: string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}))}
}

func TestSessionValidation(t *testing.T) {
	c := sessionConfig(t)
	local, s, err := ConfigureSessions(c)
	if err != nil {
		t.Fatal(err)
	}
	app := NewHandler(nil, local, nil, Config{Sessions: s}, slog.Default())
	srv := httptest.NewServer(app)
	defer srv.Close()
	remote, err := auth.NewTokenValidator(c.Issuer, c.ClientID, c.Audience, srv.URL+"/auth/jwks")
	if err != nil {
		t.Fatal(err)
	}
	sub, user := "old-subject", "alice"
	raw, err := s.access(auth.PrincipalRecord{Subject: &sub, Username: &user})
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []*auth.TokenValidator{local, remote} {
		got, err := v.Validate(t.Context(), raw)
		if err != nil || got.Subject != sub || got.ExpiresAt.Sub(got.IssuedAt.Time) != accessTTL {
			t.Fatalf("claims %v err %v", got, err)
		}
		if _, err = v.Validate(t.Context(), raw+"x"); err == nil {
			t.Fatal("tampered token accepted")
		}
	}
	for _, tc := range []struct {
		path, body string
		status     int
	}{
		{"/auth/google", `{"id_token":"invalid"}`, 401},
		{"/auth/google", `{"access_token":"wrong"}`, 422},
		{"/auth/refresh", `{"refresh_token":"invalid"}`, 401},
	} {
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, httptest.NewRequest("POST", tc.path, strings.NewReader(tc.body)))
		if rec.Code != tc.status || rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s returned %d", tc.path, rec.Code)
		}
	}
}

func TestIncompleteSessionConfig(t *testing.T) {
	c := sessionConfig(t)
	for _, links := range []string{
		`{"a":"user","b":"user"}`, `{"a":"one","a":"two"}`,
		`{"a ":"user"}`, `{"a":" user"}`, `{"a":null}`, `[]`, `{}{}`, `{"a":"one"`,
	} {
		c.Links = links
		if _, _, err := ConfigureSessions(c); err == nil {
			t.Errorf("accepted invalid links %s", links)
		}
	}
	c.Links = `{"a":"one","b":"two"}`
	if _, sessions, err := ConfigureSessions(c); err != nil || sessions.links["a"] != "one" || sessions.links["b"] != "two" {
		t.Fatal("valid mapping failed", err)
	}
	c.Links = ""
	c.PrivateKey = ""
	if _, _, err := ConfigureSessions(c); err == nil {
		t.Fatal("missing key")
	}
	c.GoogleClientID = ""
	if _, s, err := ConfigureSessions(c); err != nil || s != nil {
		t.Fatal("legacy mode unavailable")
	}
}
