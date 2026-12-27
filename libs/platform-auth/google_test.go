package platformauth

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestGoogleExchangeBoundary(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{"kid": "google", "kty": "RSA", "e": "AQAB", "n": base64.RawURLEncoding.EncodeToString(key.N.Bytes())}}})
	}))
	defer server.Close()
	v, err := NewGoogleValidator("desktop")
	if err != nil {
		t.Fatal(err)
	}
	v.keys.jwksURL = server.URL
	for _, tc := range []struct {
		name, field string
		value       any
		valid       bool
	}{
		{"canonical", "iss", GoogleIssuer, true}, {"alternate", "iss", "accounts.google.com", true},
		{"issuer", "iss", "https://example.test", false}, {"audience", "aud", "other", false},
		{"party", "azp", "other", false}, {"missing subject", "sub", "", false},
		{"unverified", "email_verified", false, false}, {"expired", "exp", 1, false},
		{"missing expiry", "exp", nil, false}, {"future", "iat", time.Now().Add(time.Hour).Unix(), false},
		{"null type", "typ", nil, false}, {"blank email", "email", " ", false},
		{"padded subject", "sub", " 123", false}, {"multiple audiences", "aud", []string{"desktop", "other"}, false},
		{"access token", "typ", "at+jwt", false}, {"bad signature", "signature", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := jwt.MapClaims{"iss": GoogleIssuer, "sub": "123", "aud": "desktop", "email": "user@gmail.com", "email_verified": true, "iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix()}
			c[tc.field] = tc.value
			token := jwt.NewWithClaims(jwt.SigningMethodRS256, c)
			token.Header["kid"] = "google"
			if tc.field == "typ" {
				token.Header["typ"] = tc.value
			}
			raw, err := token.SignedString(key)
			if err != nil {
				t.Fatal(err)
			}
			if tc.field == "signature" {
				raw += "A"
			}
			got, err := v.Validate(t.Context(), raw)
			if (err == nil) != tc.valid || tc.valid && (got.Issuer != GoogleIssuer || got.Subject != "123") {
				t.Fatalf("unexpected validation result %v %v", got, err)
			}
		})
	}
}
