package identity

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/golang-jwt/jwt/v5"
)

func TestIdentityHTTPAgainstPostgres(t *testing.T) {
	dsn := os.Getenv("IDENTITY_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set IDENTITY_TEST_DATABASE_URL to a disposable empty database")
	}
	base, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer base.Close()
	schemaName := "identity_test_" + strings.ReplaceAll(newID(), "-", "")
	if _, err := base.ExecContext(t.Context(), "CREATE SCHEMA "+schemaName); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := base.Exec("DROP SCHEMA " + schemaName + " CASCADE"); err != nil {
			t.Errorf("clean up test schema: %v", err)
		}
	}()
	databaseURL, err := url.Parse(dsn)
	if err != nil || (databaseURL.Scheme != "postgres" && databaseURL.Scheme != "postgresql") {
		t.Fatal("IDENTITY_TEST_DATABASE_URL must be a PostgreSQL URL")
	}
	options := databaseURL.Query()
	options.Set("search_path", schemaName)
	databaseURL.RawQuery = options.Encode()

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		json.NewEncoder(w).Encode(object{"keys": []object{{
			"kid": "test", "kty": "RSA", "alg": "RS256", "use": "sig",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
		}}})
	}))
	defer jwks.Close()
	issuer := "https://auth.kai.test:9000"
	db, err := Open(t.Context(), databaseURL.String(), Bootstrap{Issuer: issuer, Name: "Kai", Slug: "kai", Groups: "Engineering, Product"})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tokens, err := auth.NewTokenValidator(issuer, "desktop", "kai-api", jwks.URL)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := auth.NewServiceIdentity("agent-worker", strings.Repeat("a", 32))
	if err != nil {
		t.Fatal(err)
	}
	app := NewHandler(db, tokens, signer, Config{InitialAdminEmail: "admin@example.test", AuditKey: strings.Repeat("b", 32)},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	token := func(user, email string, verified bool, groups ...string) string {
		t.Helper()
		claims := jwt.MapClaims{"iss": issuer, "aud": []string{"kai-api"}, "client_id": "desktop", "jti": "test-access-id",
			"scp": []string{"openid", "profile", "email", "groups"},
			"sub": user, "preferred_username": user, "email": email, "email_verified": verified, "groups": groups, "name": "Seed Name",
			"iat": time.Now().Unix(), "exp": time.Now().Add(time.Hour).Unix()}
		raw := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
		raw.Header["kid"] = "test"
		raw.Header["typ"] = "at+jwt"
		signed, err := raw.SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return signed
	}
	call := func(method, path, bearer, service, body string, want int) object {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		if service != "" {
			req.Header.Set(auth.IdentityHeader, service)
		}
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Errorf("%s %s: got %d, want %d, body %s", method, path, rec.Code, want, rec.Body)
			return object{}
		}
		result := object{}
		if rec.Body.Len() > 0 && json.Unmarshal(rec.Body.Bytes(), &result) != nil {
			t.Errorf("%s %s: expected JSON object, got %s", method, path, rec.Body)
		}
		return result
	}
	id := func(result object, field string) string {
		t.Helper()
		data, ok := result[field].(string)
		if !ok || data == "" {
			t.Fatalf("missing %s in response: %v", field, result)
		}
		return data
	}
	admin := token("101", "admin@example.test", true)
	member := token("102", "member@example.test", true, "/Engineering")
	// An unverified copy of the bootstrap email carries no privileges.
	unverified := token("103", "admin@example.test", false)
	call("GET", "/health", "", "", "", 200)

	// Rows written by the SQL-backed service must work through Gin and Ent.
	existingID := newID()
	if _, err := db.ExecContext(t.Context(), `INSERT INTO users (id,subject,username,full_name)
		VALUES ($1,'provider/team+account','existing','Existing User')`, existingID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(t.Context(), `INSERT INTO user_settings (user_id,locale) VALUES ($1,'vi-VN')`, existingID); err != nil {
		t.Fatal(err)
	}
	record := call("GET", "/internal/principals/by-sub/provider%2Fteam+account", "", signer.Mint(""), "", 200)
	if record["user_id"] != existingID {
		t.Fatalf("escaped subject resolved to %v", record)
	}
	existing := call("GET", "/me", "", signer.Mint(existingID), "", 200)
	if existing["full_name"] != "Existing User" {
		t.Fatalf("existing profile read through Ent: %v", existing)
	}
	if data := call("GET", "/users/me/settings", "", signer.Mint(existingID), "", 200); data["locale"] != "vi-VN" {
		t.Fatalf("existing settings read through Ent: %v", data)
	}
	call("GET", "/me", admin, "", "", 401)
	call("POST", "/me/sync", unverified, "", "", 200)
	call("PATCH", "/org", unverified, "", `{"name":"Other"}`, 403)
	adminID := id(call("POST", "/me/sync", admin, "", "", 200), "id")
	call("PATCH", "/org", admin, "", `{"name":"Kai Lab"}`, 200)
	call("POST", "/org/groups", admin, "", `{"name":"engineering"}`, 400)
	parent := id(call("POST", "/org/groups", admin, "", `{"name":"Research"}`, 201), "id")
	child := id(call("POST", "/org/groups", admin, "", `{"name":"Applied","parent_group_id":"`+parent+`"}`, 201), "id")
	call("PATCH", "/org/groups/"+child, admin, "", `{"description":"Applied research"}`, 200)
	call("DELETE", "/org/groups/"+parent, admin, "", "", 204)
	call("GET", "/org/groups", admin, "", "", 200)
	call("GET", "/org", admin, "", "", 200)

	var groupID string
	if err := db.QueryRow("SELECT id FROM groups WHERE name='Engineering'").Scan(&groupID); err != nil {
		t.Fatal(err)
	}
	call("POST", "/org/invitations", admin, "", `{"email":"member@example.test","create_account":true}`, 400)
	invite := call("POST", "/org/invitations", admin, "", `{"email":"member@example.test","group_ids":["`+groupID+`"]}`, 201)
	if invite["account_created"] != false || invite["account_setup_url"] != nil {
		t.Fatalf("unexpected account provisioning fields: %v", invite)
	}
	memberID := id(call("POST", "/me/sync", member, "", "", 200), "id")
	call("DELETE", "/org/invitations/"+id(invite, "id"), admin, "", "", 400)
	call("GET", "/org/invitations?include_closed=true", admin, "", "", 200)
	revoked := call("POST", "/org/invitations", admin, "", `{"email":"other@example.test"}`, 201)
	call("DELETE", "/org/invitations/"+id(revoked, "id"), admin, "", "", 204)
	call("GET", "/internal/principals/by-sub/102", member, "", "", 401)
	service := signer.Mint("")
	call("GET", "/internal/principals/by-sub/102", "", service, "", 200)
	call("GET", "/me/scopes", "", signer.Mint(memberID), "", 200)
	call("PATCH", "/org/members/"+adminID, admin, "", `{"role":"MEMBER"}`, 400)
	call("GET", "/org/members", member, "", "", 200)
	call("GET", "/org/members?include_deactivated=true", member, "", "", 403)
	call("PATCH", "/org/members/"+memberID, admin, "", `{"role":"MEMBER"}`, 200)

	groupPath := "/org/groups/" + groupID + "/members"
	call("PATCH", groupPath+"/"+memberID, admin, "", `{"role":"GROUP_ADMIN"}`, 200)
	call("POST", "/me/sync", token("102", "member@example.test", true), "", "", 200)
	call("PATCH", "/org/groups/"+groupID, member, "", `{"description":"edited by group admin"}`, 200)
	call("DELETE", groupPath+"/"+memberID, admin, "", "", 204)
	call("POST", "/me/sync", member, "", "", 200)
	if data := call("GET", groupPath, member, "", "", 200); len(data["members"].([]any)) != 0 {
		t.Fatal("claim sync restored an excluded member")
	}
	call("POST", groupPath, admin, "", `{"user_id":"`+memberID+`"}`, 201)

	call("PUT", "/me", member, "", `{"full_name":"Edited Name","date_of_birth":"1999-12-01"}`, 200)
	data := call("PUT", "/me", member, "", `{"full_name":null}`, 200)
	if data["full_name"] != "Edited Name" || data["date_of_birth"] != "1999-12-01" {
		t.Fatal("profile update cleared omitted or null fields")
	}
	data = call("POST", "/me/sync", member, "", "", 200)
	if data["full_name"] != "Edited Name" {
		t.Fatal("sync overwrote the application display name")
	}
	call("PATCH", "/users/me/settings", member, "", `{"locale":"vi-VN","week_start":1}`, 200)
	call("PATCH", "/users/me/settings", member, "", `{"locale":null}`, 200)
	data = call("GET", "/users/me/settings", member, "", "", 200)
	if data["locale"] != nil || data["week_start"] != float64(1) {
		t.Fatalf("unexpected settings: %v", data)
	}

	call("PUT", "/users/me/preferences", member, "", `{"city":"Hanoi"}`, 409)
	call("POST", "/users/me/consent", member, "", `{"version":"old","categories":{},"data_source":"manual"}`, 400)
	call("POST", "/users/me/consent", member, "", `{"version":"v1","categories":{"timezone":true},"data_source":"manual","timezone":"Asia/Ho_Chi_Minh","city":"Hanoi"}`, 200)
	call("PUT", "/users/me/preferences", member, "", `{"city":"Hanoi"}`, 200)
	call("GET", "/users/me/preferences", member, "", "", 200)
	path := "/internal/users/" + memberID + "/context"
	data = call("GET", path, "", service, "", 200)
	if data["city"] != nil || data["utc_offset_minutes"] != float64(420) {
		t.Fatalf("unexpected consent projection: %v", data)
	}

	call("POST", "/users/me/consent", member, "", `{"version":"v1","categories":{"location":true},"data_source":"manual","city":"Hanoi"}`, 200)
	var savedTimezone *string
	if err := db.QueryRow("SELECT timezone FROM preferences WHERE user_id=$1", memberID).Scan(&savedTimezone); err != nil || savedTimezone != nil {
		t.Fatalf("renewed consent retained a disallowed stored timezone: %v, %v", savedTimezone, err)
	}
	call("DELETE", "/users/me/preferences", member, "", "", 204)
	data = call("GET", path, "", service, "", 200)
	if data["timezone"] != nil {
		t.Fatalf("revoked timezone was returned: %v", data)
	}
	var consentActions int
	if err := db.QueryRow("SELECT count(*) FROM consent_log WHERE user_id=$1", memberID).Scan(&consentActions); err != nil || consentActions != 3 {
		t.Fatalf("expected two grants and one revoke, count %d, error %v", consentActions, err)
	}

	// Deactivation and concurrent sign-ins cannot re-add a user's groups.
	var signIns sync.WaitGroup
	for range 3 {
		signIns.Go(func() {
			req := httptest.NewRequest("POST", "/me/sync", bytes.NewReader(nil))
			req.Header.Set("Authorization", "Bearer "+member)
			rec := httptest.NewRecorder()
			app.ServeHTTP(rec, req)
			if rec.Code != 200 && rec.Code != 403 {
				t.Errorf("concurrent sync: %d %s", rec.Code, rec.Body)
			}
		})
	}
	call("DELETE", "/org/members/"+memberID, admin, "", "", 200)
	signIns.Wait()
	call("GET", path, "", service, "", 410)
	call("GET", "/internal/principals/"+memberID, "", service, "", 410)
	call("POST", "/me/sync", member, "", "", 403)
	call("POST", "/org/members/"+memberID+"/reactivate", admin, "", "", 200)
	call("POST", "/me/sync", member, "", "", 200)
	call("GET", path, "", service, "", 200)

	t.Run("Google linking and single-use refresh", func(t *testing.T) {
		c := sessionConfig(t)
		c.LegacyJWKS = jwks.URL
		v, sessions, err := ConfigureSessions(c)
		if err != nil {
			t.Fatal(err)
		}
		sessions.google = func(_ context.Context, sub string) (auth.GoogleIdentity, error) {
			return auth.GoogleIdentity{RegisteredClaims: jwt.RegisteredClaims{Subject: sub, Issuer: auth.GoogleIssuer}, Verified: true, HostedDomain: "example.test", Email: "New.Admin@example.test", Name: "Google Name"}, nil
		}
		app = NewHandler(db, v, signer, Config{Sessions: sessions, InitialAdminEmail: "admin@example.test"}, slog.Default())
		const body = `{"id_token":"google-id"}`
		call("POST", "/auth/google", "", "", body, 403)
		sessions.links = map[string]string{"google-id": adminID}
		pair := call("POST", "/auth/google", "", "", body, 200)
		sessions.links = nil
		after := call("GET", "/me", id(pair, "access_token"), "", "", 200)
		if after["id"] != adminID || after["full_name"] != "Seed Name" || after["username"] != "new.admin@example.test" || after["email"] != "new.admin@example.test" {
			t.Fatalf("profile not synced from Google: %v", after)
		}
		if pair["expires_in"] != float64(900) {
			t.Fatal("unexpected lifetime")
		}
		call("POST", "/auth/google", "", "", body, 200)
		call("POST", "/auth/google", member, "", body, 403)
		call("POST", "/auth/google", admin, "", `{"id_token":"other"}`, 403)
		taken := call("POST", "/auth/google", member, "", `{"id_token":"member"}`, 200)
		if call("GET", "/me", id(taken, "access_token"), "", "", 200)["email"] == "new.admin@example.test" {
			t.Fatal("took an address another account holds")
		}
		refresh := `{"refresh_token":"` + id(pair, "refresh_token") + `"}`
		next := call("POST", "/auth/refresh", "", "", refresh, 200)
		call("POST", "/auth/refresh", "", "", refresh, 401)
		if id(next, "refresh_token") == id(pair, "refresh_token") {
			t.Fatal("refresh token reused")
		}
		if id(call("POST", "/me/sync", id(next, "access_token"), "", "", 200), "id") != adminID {
			t.Fatal("lost existing user")
		}
	})
}
