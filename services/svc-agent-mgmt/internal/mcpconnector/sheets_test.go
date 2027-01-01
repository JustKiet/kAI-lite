package mcpconnector

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/database"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/gin-gonic/gin"
)

func testSheets(t *testing.T, db *sql.DB) userSheets {
	t.Helper()
	g, err := NewSheets(db, `{"ClientID":"client","ClientSecret":"synthetic","Callback":"https://kai.example/mcp-connectors/oauth/sheets/callback","KeyID":"v1"}`,
		fmt.Sprintf(`{"v1":"%s","v2":"%s"}`, strings.Repeat("ab", 32), strings.Repeat("cd", 32)), "", "")
	if err != nil {
		t.Fatal(err)
	}
	return g.forUser("alice")
}

func TestSheetsBoundaries(t *testing.T) {
	for _, area := range []string{"A1", "A1:J51", "J1:A2", "A3:B2", "Other!A1:B2", "https://example.org", "A1:J50\n"} {
		if validArea(area) {
			t.Errorf("accepted %s", area)
		}
	}
	if !validArea("A1:J50") || validScope("openid email") || validScope(requestedScopes+" extra") {
		t.Fatal("scope or range")
	}
	g := testSheets(t, nil)
	grant := sheetGrant{sheetBinding: g.binding("connector", "id", "active"), Refresh: "synthetic"}
	data, err := g.seal(grant)
	if err != nil {
		t.Fatal(err)
	}
	g.KeyID = "v2"
	if _, err = g.unseal(grant.sheetBinding, "v1", data); err != nil {
		t.Fatal(err)
	}
	for _, b := range []sheetBinding{g.binding("other", "id", "active"), g.binding("connector", "id", "confirm"), g.binding("connector", "changed", "active")} {
		if _, err = g.unseal(b, "v1", data); err == nil {
			t.Fatal("substituted grant")
		}
	}
	g = g.forUser("bob")
	if _, err = g.unseal(g.binding("connector", "id", "active"), "v1", data); err == nil {
		t.Fatal("wrong owner")
	}
}

type fakeGoogle func(*http.Request) (*http.Response, error)

func (f fakeGoogle) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type sheetsResolver struct{ gatewayTestResolver }

func (sheetsResolver) ByUserID(_ context.Context, user string) (auth.PrincipalRecord, error) {
	org := "workspace"
	return auth.PrincipalRecord{UserID: user, OrganizationID: &org}, nil
}

func TestSheetsConnections(t *testing.T) {
	dsn := os.Getenv("SHEETS_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set SHEETS_TEST_DATABASE_URL for a disposable PostgreSQL instance")
	}
	ctx := context.Background()
	admin, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schema := "pilot_" + strconv.FormatInt(time.Now().UnixNano(), 10)
	if _, err = admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec("DROP SCHEMA " + schema + " CASCADE")
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, pool, err := database.OpenWithPool(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(query string) {
		t.Helper()
		if _, err := pool.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO agent_configs(id,user_id,name,model_name,created_at,updated_at) VALUES('pilot','alice','Test','test',now(),now());
 INSERT INTO mcp_connectors(id,owner_user_id,name,slug,url,transport,auth_type,is_builtin,builtin_key,created_at,updated_at)
 VALUES('c','alice','Sheets','sheets','https://example.org','streamable_http','none',true,'sheets',now(),now());
 INSERT INTO agent_mcp_connectors VALUES('pilot','c','["read_range"]',now())`)
	g := testSheets(t, pool)
	var refreshes, reads, revokes atomic.Int32
	var offline bool
	var nonce, challenge string
	scope := requestedScopes
	issuer := auth.GoogleIssuer
	g.verify = func(_ context.Context, token string) (auth.GoogleIdentity, error) {
		var user auth.GoogleIdentity
		if token != "id-token" {
			t.Error("missing ID token")
		}
		user.Subject, user.Issuer, user.Nonce, user.Email, user.Verified = "google-user", issuer, nonce, "test@example.org", true
		return user, nil
	}
	g.client.Transport = fakeGoogle(func(r *http.Request) (*http.Response, error) {
		body := "{}"
		switch r.URL.Host + r.URL.Path {
		case "oauth2.googleapis.com/token":
			if r.FormValue("grant_type") == "refresh_token" {
				refreshes.Add(1)
				body = `{"access_token":"renewed","expires_in":3600}`
			} else {
				if digest(r.FormValue("code_verifier")) != challenge {
					t.Error("PKCE mismatch")
				}
				if r.FormValue("code") == "bob-code" {
					body = fmt.Sprintf(`{"id_token":"id-token","access_token":"bob-access","expires_in":3600,"refresh_token":"bob-refresh","scope":%q}`, scope)
					break
				}
				body = fmt.Sprintf(`{"id_token":"id-token","access_token":"short-lived","expires_in":1,"refresh_token":"private-refresh","scope":%q}`, scope)
			}
		case "sheets.googleapis.com/v4/spreadsheets/sheet/values/'Test'!A1:B2":
			if r.Header.Get("Authorization") == "Bearer bob-access" {
				body = `{"values":[["bob"]]}`
				break
			}
			reads.Add(1)
			if r.Header.Get("Authorization") != "Bearer renewed" {
				t.Error("missing refresh")
			}
			if offline {
				return nil, fmt.Errorf("private transport failure")
			}
			body = `{"values":[["synthetic"]],"ignored":"private"}`
		case "backend.composio.dev/api/v3/tools/execute/GOOGLESHEETS_VALUES_GET":
			if r.Method != "POST" || r.URL.String() != composioReadURL || r.Header.Get("x-api-key") != "synthetic-project" || r.Header.Get("Authorization") != "" {
				t.Error("incorrect Composio headers")
			}
			raw, err := io.ReadAll(r.Body)
			var payload struct {
				Arguments map[string]string `json:"arguments"`
				Auth      struct {
					Parameters []map[string]string `json:"parameters"`
				} `json:"custom_auth_params"`
			}
			if err != nil || json.Unmarshal(raw, &payload) != nil || strings.Contains(string(raw), "private-refresh") || strings.Contains(string(raw), "synthetic-project") || len(payload.Auth.Parameters) != 1 {
				t.Error("unexpected Composio payload")
			} else {
				h := payload.Auth.Parameters[0]
				if h["name"] != "Authorization" || h["value"] != "Bearer renewed" || h["in"] != "header" || payload.Arguments["range"] != "'Test'!A1:B2" || payload.Arguments["spreadsheet_id"] != "sheet" {
					t.Error("unexpected delegated read")
				}
			}
			body = `{"successful":true,"data":{"values":[["synthetic"]]},"log_id":"internal"}`
		case "oauth2.googleapis.com/revoke":
			if revokes.Add(1) == 1 {
				return nil, fmt.Errorf("revoke temporarily unavailable")
			}
			if r.FormValue("token") != "private-refresh" {
				t.Error("lost refresh token")
			}
		default:
			t.Error("wrong destination")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}, nil
	})
	start := func() (string, string) {
		res, err := g.start(ctx, "c")
		if err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(res.AuthorizeURL)
		nonce = u.Query().Get("nonce")
		challenge = u.Query().Get("code_challenge")
		return u.Query().Get("state"), res.Handle
	}
	for _, bad := range []string{"expired", "scope", "nonce", "issuer"} {
		state, _ := start()
		switch bad {
		case "expired":
			exec("UPDATE sheets_links SET deadline=now()-interval '1 second'")
		case "scope":
			scope = "openid"
		case "nonce":
			nonce = "wrong"
		case "issuer":
			issuer = "invalid"
		}
		if g.exchange(ctx, state, "code") == nil {
			t.Fatal(bad)
		}
		issuer, scope = auth.GoogleIssuer, requestedScopes
		exec("DELETE FROM sheets_links")
	}
	state, handle := start()
	if err = g.exchange(ctx, state, "code"); err != nil {
		t.Fatal(err)
	}
	if g.exchange(ctx, state, "code") == nil {
		t.Fatal("replayed state")
	}
	status, err := g.account(ctx, "c", "status", handle, "")
	if err != nil || status.Label != "t***@example.org" {
		t.Fatal("pending status", err)
	}
	if status.ComposioConfirmation != "" {
		t.Fatal("unexpected Composio option")
	}
	g.composioKey = "synthetic-project"
	if _, err = g.account(ctx, "c", "confirm_composio", handle, status.Confirmation); err == nil {
		t.Fatal("direct confirmation switched to Composio")
	}
	if _, err = g.account(ctx, "c", "confirm", "other", status.Confirmation); err == nil {
		t.Fatal("wrong client")
	}
	if _, err = g.account(ctx, "c", "confirm", handle, "wrong"); err == nil {
		t.Fatal("wrong account")
	}
	if _, err = g.account(ctx, "c", "confirm", handle, status.Confirmation); err != nil {
		t.Fatal(err)
	}
	if _, err = g.account(ctx, "c", "confirm", handle, status.Confirmation); err == nil {
		t.Fatal("replayed confirmation")
	}
	g.KeyID = "v2"
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if _, err := g.access(ctx, "c", ""); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if refreshes.Load() != 1 {
		t.Fatal("concurrent refresh")
	}
	delete(g.keys, "v1")

	key := strings.Repeat("g", 32)
	gateway, _ := NewGatewayConfig("http://gateway", key, strings.Repeat("p", 32))
	signer, _ := auth.NewServiceIdentity("svc-mcp-gateway", key)
	router := gin.New()
	New(db, &httpapi.API{Auth: auth.Authenticator{Resolver: sheetsResolver{}}}, Config{Connectors: &ConnectorConfig{Gateway: gateway, Sheets: g.Sheets}}).RegisterRoutes(router)
	const path = "/internal/mcp-gateway/agents/pilot/connectors/c/sheets/read-range"
	const body = `{"sheet":"sheet","tab":"Test","range":"A1:B2"}`
	call := func(user, payload, nonce string, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", path, strings.NewReader(payload))
		token := signer.Mint(user)
		stamp := strconv.FormatInt(time.Now().Unix(), 10)
		r.Header.Set(auth.IdentityHeader, token)
		r.Header.Set("X-Sheets-Time", stamp)
		r.Header.Set("X-Sheets-Nonce", nonce)
		mac := hmac.New(sha256.New, []byte(key))
		io.WriteString(mac, strings.Join([]string{"kai.sheets.v1", "POST", path, token, stamp, nonce, payload}, "\n"))
		r.Header.Set("X-Sheets-Signature", hex.EncodeToString(mac.Sum(nil)))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("got %d, want %d", w.Code, want)
		}
		expected := `{"values":[["synthetic"]]}`
		if user == "bob" {
			expected = `{"values":[["bob"]]}`
		}
		if want == 200 && strings.TrimSpace(w.Body.String()) != expected {
			t.Error("unexpected result")
		}
	}
	next := func() string { return randomHandle()[:32] }
	once := next()
	call("bob", body, next(), 403)
	call("alice", `{"sheet":"sheet","tab":"Test","range":"A1:B2","owner":"bob"}`, next(), 422)
	call("alice", body, once, 200)
	call("alice", body, once, 403)
	// Bob can see the same agent. Neither the link nor Alice's confirmation grants him access.
	exec(`UPDATE agent_configs SET visibility='ORG',organization_id='workspace';
 INSERT INTO mcp_connectors(id,owner_user_id,name,slug,url,transport,auth_type,is_builtin,builtin_key,created_at,updated_at)
 VALUES('b','bob','Sheets','sheets','https://example.org','streamable_http','none',true,'sheets',now(),now())`)
	call("bob", body, next(), 403)
	bob := g.forUser("bob")
	link, err := bob.start(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	signIn, _ := url.Parse(link.AuthorizeURL)
	nonce, challenge = signIn.Query().Get("nonce"), signIn.Query().Get("code_challenge")
	if err = g.exchange(ctx, signIn.Query().Get("state"), "bob-code"); err != nil {
		t.Fatal(err)
	}
	pending, err := bob.account(ctx, "b", "status", link.Handle, "")
	if err != nil || pending.Confirmation == "" {
		t.Fatal("missing Bob confirmation", err)
	}
	if _, err = g.account(ctx, "b", "confirm", link.Handle, pending.Confirmation); err == nil {
		t.Fatal("other principal confirmed grant")
	}
	if _, err = bob.account(ctx, "b", "confirm", link.Handle, pending.Confirmation); err != nil {
		t.Fatal(err)
	}
	call("bob", body, next(), 200)
	exec(`UPDATE agent_configs SET visibility='PERSONAL',organization_id=NULL`)
	call("bob", body, next(), 403)
	exec("UPDATE agent_mcp_connectors SET enabled_tools=NULL")
	call("alice", body, next(), 403)
	exec("UPDATE agent_mcp_connectors SET enabled_tools='[\"read_range\"]'")
	offline = true
	call("alice", body, next(), 502)
	offline = false
	exec("DELETE FROM agent_mcp_connectors")
	call("alice", body, next(), 403)
	exec(`INSERT INTO agent_mcp_connectors VALUES('pilot','c','["read_range"]',now())`)
	status, err = g.account(ctx, "c", "disconnect", "", "")
	if err != nil || status.Phase != "revoking" {
		t.Fatal("expected revocation pending", err)
	}
	call("alice", body, next(), 403)
	g.cleanup(ctx)
	status, err = g.account(ctx, "c", "status", "", "")
	if err != nil || status.Phase != "disconnected" || revokes.Load() != 2 {
		t.Fatal("revocation retry failed", err)
	}
	call("alice", body, next(), 403)
	state, handle = start()
	if err = g.exchange(ctx, state, "code"); err != nil {
		t.Fatal(err)
	}
	status, err = g.account(ctx, "c", "status", handle, "")
	if err != nil || status.ComposioConfirmation == "" {
		t.Fatal("missing opt-in")
	}
	status, err = g.account(ctx, "c", "confirm_composio", handle, status.ComposioConfirmation)
	if err != nil || !status.ViaComposio {
		t.Fatal("confirmation failed", err)
	}
	call("alice", body, next(), 200)
	g.composioKey = ""
	call("alice", body, next(), 502)
	if reads.Load() != 2 {
		t.Fatal("unexpected provider calls")
	}
}

func TestSheetRequestIntegrity(t *testing.T) {
	gateway, err := NewGatewayConfig("http://gateway", strings.Repeat("g", 32), strings.Repeat("p", 32))
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/internal/mcp-gateway/agents/a/connectors/c/sheets/read-range", nil)
	token := gateway.identity.Mint("alice")
	body := []byte(`{"sheet":"sheet","tab":"Test","range":"A1:B2"}`)
	nonce := randomHandle()[:32]
	sign := func(ts time.Time) {
		stamp := strconv.FormatInt(ts.Unix(), 10)
		r.Header.Set(auth.IdentityHeader, token)
		r.Header.Set("X-Sheets-Time", stamp)
		r.Header.Set("X-Sheets-Nonce", nonce)
		mac := hmac.New(sha256.New, gateway.signingKey)
		io.WriteString(mac, strings.Join([]string{"kai.sheets.v1", "POST", r.URL.Path, token, stamp, nonce, string(body)}, "\n"))
		r.Header.Set("X-Sheets-Signature", hex.EncodeToString(mac.Sum(nil)))
	}
	sign(time.Now().Add(-time.Minute))
	if gateway.verifyRead(r, body) {
		t.Fatal("accepted stale signature")
	}
	sign(time.Now())
	if !gateway.verifyRead(r, body) || gateway.verifyRead(r, []byte("{}")) {
		t.Fatal("body integrity")
	}
	r.Header.Set(auth.IdentityHeader, gateway.identity.Mint("bob"))
	if gateway.verifyRead(r, body) {
		t.Fatal("user substitution")
	}
	r.Header.Set(auth.IdentityHeader, token)
	r.URL.Path = "/internal/mcp-gateway/agents/b/connectors/c/sheets/read-range"
	if gateway.verifyRead(r, body) {
		t.Fatal("agent substitution")
	}
}

func TestSheetsCallbackOrigins(t *testing.T) {
	local := "http://127.0.0.1:8002" + sheetsCallback
	for _, raw := range []string{local, "https://kai.example" + sheetsCallback} {
		if !validSheetsCallback(raw) {
			t.Errorf("rejected %q", raw)
		}
	}
	for _, raw := range []string{"http://kai.example" + sheetsCallback, "http://127.0.0.1:8003" + sheetsCallback,
		"http://127.0.0.1:8002@kai.example" + sheetsCallback, local + "/", local + "?next=1", local + "#fragment", "https://user@kai.example" + sheetsCallback} {
		if validSheetsCallback(raw) {
			t.Errorf("accepted %q", raw)
		}
	}
}

func TestComposioResponse(t *testing.T) {
	g := testSheets(t, nil)
	g.composioKey = "synthetic"
	for _, tc := range []struct {
		code int
		body string
		ok   bool
	}{
		{200, `{"successful":true,"data":"{\"values\":[[\"ok\"]]}"}`, true},
		{200, `{"successful":false,"data":{"values":[["ignored"]]}}`, false},
		{200, `{"successful":true,"data":{}}`, false},
		{401, "secret upstream error", false},
		{200, strings.Repeat(" ", 33000), false},
	} {
		g.client.Transport = fakeGoogle(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: tc.code, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})
		rows, err := g.composioValues(context.Background(), sheetTarget{ID: "sheet", Tab: "Test", Area: "A1:B2"}, "temporary")
		if tc.ok && (err != nil || len(rows) != 1 || rows[0][0] != "ok") {
			t.Fatal("bad result")
		}
		if !tc.ok && (err != providerFailure || rows != nil) {
			t.Fatal("provider error leaked")
		}
	}
}

func TestSheetTargets(t *testing.T) {
	target := sheetTarget{ID: "https://docs.google.com/spreadsheets/d/abcdef-123/edit?usp=sharing#gid=5", Tab: "Pat's Q1", Area: "AA301:AB550"}
	if !target.validate() || target.ID != "abcdef-123" || target.a1() != "'Pat''s Q1'!AA301:AB550" {
		t.Fatal("target normalization")
	}
	for _, input := range []string{"https://example.org/spreadsheets/d/id", "../id", "https://docs.google.com@evil.example/spreadsheets/d/id", "https://docs.google.com/spreadsheets/d/../x", ""} {
		target.ID = input
		if target.validate() {
			t.Fatal("accepted invalid spreadsheet")
		}
	}
}
