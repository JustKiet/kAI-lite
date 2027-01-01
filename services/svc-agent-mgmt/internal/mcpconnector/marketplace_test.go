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

	fernet "github.com/fernet/fernet-go"
	"testing"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/database"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/gin-gonic/gin"
)

func TestMarketplaceAccountAndExecution(t *testing.T) {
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
	exec(`INSERT INTO agent_configs(id,user_id,name,model_name,created_at,updated_at,visibility,organization_id) VALUES('pilot','alice','Test','test',now(),now(),'PERSONAL',NULL)`)
	m := NewMarketplace(pool, "test")
	calls := 0
	m.client.Transport = fakeGoogle(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "backend.composio.dev" || r.Header.Get("x-api-key") != "test" {
			t.Fatal("invalid request")
		}
		var body string
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v3/toolkits/example":
			body = `{"slug":"example","name":"Example"}`
		case "GET /api/v3/tools":
			if r.URL.Query().Get("toolkit_slug") != "example" {
				t.Fatal("unscoped tools")
			}
			body = `{"items":[{"slug":"EXAMPLE_READ","toolkit":{"slug":"example"},"input_parameters":{"type":"object"},"version":"v1"}]}`
		case "POST /api/v3/tool_router/session":
			body = `{"session_id":"trs_test"}`
		case "POST /api/v3/tool_router/session/trs_test/link":
			body = `{"redirect_url":"https://connect.composio.dev/link/test","connected_account_id":"ca_private"}`
		case "GET /api/v3/connected_accounts/ca_private":
			body = `{"id":"ca_private","status":"ACTIVE","toolkit":{"slug":"example"},"user_id":"alice"}`
		case "POST /api/v3/tools/execute/EXAMPLE_READ":
			var data map[string]any
			if json.NewDecoder(r.Body).Decode(&data) != nil || data["connected_account_id"] != "ca_private" || data["user_id"] != "alice" || data["version"] != "v1" {
				t.Fatal("account or action override")
			}
			calls++
			body = `{"successful":true,"data":{"ok":true},"log_id":"hidden"}`
		case "DELETE /api/v3/connected_accounts/ca_private":
			body = "{}"
		default:
			t.Fatal(r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}, nil
	})
	key := strings.Repeat("g", 32)
	gateway, _ := NewGatewayConfig("http://gateway", key, strings.Repeat("p", 32))
	signer, _ := auth.NewServiceIdentity("svc-mcp-gateway", key)
	cfg := &ConnectorConfig{Gateway: gateway, Market: m, key: &fernet.Key{}}
	s := New(db, &httpapi.API{Auth: auth.Authenticator{Resolver: sheetsResolver{}}}, Config{Connectors: cfg})
	router := gin.New()
	s.RegisterRoutes(router)
	alice, _ := (sheetsResolver{}).ByUserID(ctx, "alice")
	preview := httptest.NewRequest("GET", "/", nil)
	preview.SetPathValue("toolkit", "example")
	result := httptest.NewRecorder()
	if err := s.previewToolkit(result, preview, alice); err != nil {
		t.Fatal(err)
	}
	if body := result.Body.String(); !strings.Contains(body, `"name":"READ"`) || !strings.Contains(body, `"auth_type":"oauth2"`) || strings.Contains(body, "object") {
		t.Fatalf("unexpected preview %s", body)
	}
	if n, err := db.MCPConnector.Query().Count(ctx); err != nil || n != 0 {
		t.Fatalf("preview created connectors: %d, %v", n, err)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", "/", nil)
	r.SetPathValue("toolkit", "example")
	if err := s.install(w, r, alice); err != nil {
		t.Fatal(err)
	}
	id, err := db.MCPConnector.Query().OnlyID(ctx)
	if err != nil {
		t.Fatal(err)
	}
	r.SetPathValue("connector_id", id)
	r.SetPathValue("agent_id", "pilot")
	action := func(verb string) {
		t.Helper()
		r.Body = io.NopCloser(strings.NewReader(fmt.Sprintf(`{"action":%q}`, verb)))
		if err := s.marketAccount(httptest.NewRecorder(), r, alice); err != nil {
			t.Fatal(err)
		}
	}
	action("start")
	for _, grant := range []string{"null", `["WRITE"]`, `["READ"]`} {
		r.Body = io.NopCloser(strings.NewReader(`{"enabled_tools":` + grant + "}"))
		err = s.attachConnector(httptest.NewRecorder(), r, alice)
		if (err == nil) != (grant == `["READ"]`) {
			t.Fatal("wrong grant", grant, err)
		}
	}
	exec(`UPDATE agent_configs SET visibility='ORG',organization_id='workspace'`)
	path := "/internal/mcp-gateway/agents/pilot/connectors/" + id + "/composio"
	call := func(user, name, nonce string, want int) {
		t.Helper()
		payload := fmt.Sprintf(`{"name":%q,"arguments":{"connected_account_id":"attacker"}}`, name)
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
		if w.Code != want || strings.Contains(w.Body.String(), "hidden") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	next := func() string { return randomHandle()[:32] }
	call("alice", "READ", next(), 403)
	action("check")
	call("bob", "READ", next(), 403)
	call("alice", "WRITE", next(), 403)
	nonce := next()
	call("alice", "READ", nonce, 200)
	call("alice", "READ", nonce, 403)
	action("disconnect")
	call("alice", "READ", next(), 403)
	action("remove")
	if calls != 1 {
		t.Fatal(calls)
	}
}

func TestMarketplaceGrant(t *testing.T) {
	c := connector{OwnerID: "a", Builtin: true, BuiltinKey: ptr("composio:example"), Tools: []toolInfo{{Name: "READ", Remote: "EXAMPLE_READ", Version: "v1"}}}
	l := connectorLink{Connector: c, Tools: []string{"READ"}}
	if len(marketTools(l, "a")) != 1 || len(marketTools(l, "b")) != 0 {
		t.Fatal("ownership")
	}
	for _, tools := range [][]string{nil, {}, {"READ", "READ"}, {"WRITE"}} {
		l.Tools = tools
		if len(marketTools(l, "a")) != 0 {
			t.Fatal(tools)
		}
	}
}
