package app

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/catalog"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

// The kAI agent a run without one of its own answers as holds web search and no
// other connector: not documents or calendar, and nothing a user added.
func TestDefaultAgentToolsetAgainstPostgres(t *testing.T) {
	dsn := os.Getenv("AGENT_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("Set AGENT_TEST_DATABASE_URL to run the integration test")
	}
	db := agentTestDB(t, dsn)
	workerKey, gatewayKey := strings.Repeat("k", 32), strings.Repeat("g", 32)
	worker, err := auth.NewServiceIdentity("wkr-agent", workerKey)
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := auth.NewServiceIdentity("svc-mcp-gateway", gatewayKey)
	if err != nil {
		t.Fatal(err)
	}

	// The gateway's catalog: what the deployment configures, and whether it answers at all.
	var offered atomic.Value
	offered.Store([]string{"calendar", "documents", "exa"})
	var down atomic.Bool
	gatewayServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, err := gateway.Verify(r.Header.Get(auth.IdentityHeader))
		if err != nil || claims.Service != "svc-agent-mgmt" || claims.UserID == nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.URL.Path != "/internal/builtins" || down.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		builtins := []map[string]any{}
		for _, key := range offered.Load().([]string) {
			builtins = append(builtins, map[string]any{"key": key, "name": key, "tools": []map[string]any{
				{"name": key + "_tool", "input_schema": map[string]string{"type": "object"}},
			}})
		}
		httpapi.Respond(w, 200, map[string]any{"builtins": builtins})
	}))
	t.Cleanup(gatewayServer.Close)

	config, err := mcpconnector.NewConnectorConfig(base64.URLEncoding.EncodeToString(make([]byte, 32)), "http://localhost:8002", nil)
	if err != nil {
		t.Fatal(err)
	}
	if config.Gateway, err = mcpconnector.NewGatewayConfig(gatewayServer.URL, gatewayKey, workerKey); err != nil {
		t.Fatal(err)
	}
	org, owner, member, newcomer := common.UID(), common.UID(), common.UID(), common.UID()
	users := testResolver{}
	for _, id := range []string{owner, member, newcomer} {
		users[id] = auth.PrincipalRecord{UserID: id, OrganizationID: &org, OrgRole: ptr(auth.Member)}
	}
	handler := New(db, Config{
		Auth:    auth.Authenticator{Identity: worker, Resolver: users},
		Catalog: catalog.NewCatalog("gpt-4o-mini"), Connectors: config,
	}, slog.New(slog.NewTextHandler(io.Discard, nil))).Handler()

	call := func(t *testing.T, user, method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if user != "" {
			identity := worker
			if strings.HasPrefix(path, "/internal/mcp-gateway/") {
				identity = gateway
			}
			req.Header.Set(auth.IdentityHeader, identity.Mint(user))
		}
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		if out.Code != status {
			t.Fatalf("%s %s returned %d, want %d: %s", method, path, out.Code, status, out.Body.String())
		}
		return out
	}
	type toolset struct {
		Version     string           `json:"config_version"`
		Connections []map[string]any `json:"connections"`
		Missing     []map[string]any `json:"missing"`
	}
	read := func(t *testing.T, user, path string) toolset {
		t.Helper()
		var out toolset
		if err := json.Unmarshal(call(t, user, http.MethodGet, path, "", 200).Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	slugs := func(set toolset) []string {
		names := []string{}
		for _, c := range set.Connections {
			names = append(names, c["slug"].(string))
		}
		return names
	}
	const defaultToolset = "/internal/agents/default/toolset"
	const gatewayToolset = "/internal/mcp-gateway/agents/default/toolset"

	// A user who has never opened the connector list gets web search, with all its tools, and neither of the
	// other built-ins the gateway offers.
	first := read(t, member, defaultToolset)
	if got := slugs(first); !slices.Equal(got, []string{"exa"}) || len(first.Missing) != 0 || first.Version == "" {
		t.Fatalf("default toolset = %v (missing %v)", got, first.Missing)
	}
	if c := first.Connections[0]; c["auth"] != "builtin" || c["builtin_key"] != "exa" || c["url"] != "" || c["enabled_tools"] != nil {
		t.Fatalf("unexpected web search connection: %v", c)
	}
	// The gateway resolves the same set for its tool calls, with its own key only.
	if viaGateway := read(t, member, gatewayToolset); !reflect.DeepEqual(viaGateway, first) {
		t.Fatalf("gateway toolset differs: %v", viaGateway)
	}
	req := httptest.NewRequest(http.MethodGet, gatewayToolset, nil)
	req.Header.Set(auth.IdentityHeader, worker.Mint(member))
	rejected := httptest.NewRecorder()
	handler.ServeHTTP(rejected, req)
	if rejected.Code != http.StatusUnauthorized {
		t.Fatalf("worker key on the gateway route returned %d", rejected.Code)
	}
	call(t, "", http.MethodGet, defaultToolset, "", 401)

	// Each user resolves their own row, so nobody borrows another's connector.
	mine, theirs := read(t, member, defaultToolset), read(t, owner, defaultToolset)
	if len(theirs.Connections) != 1 || mine.Connections[0]["connector_id"] == theirs.Connections[0]["connector_id"] {
		t.Fatalf("another user's default toolset = %v", theirs.Connections)
	}

	// The documents and calendar rows now exist for this user, and still stay out.
	var listed []struct {
		ID  string  `json:"id"`
		Key *string `json:"builtin_key"`
	}
	if err := json.Unmarshal(call(t, member, http.MethodGet, "/mcp-connectors", "", 200).Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	rows := map[string]string{}
	for _, c := range listed {
		if c.Key != nil {
			rows[*c.Key] = c.ID
		}
	}
	if rows["calendar"] == "" || rows["documents"] == "" || rows["exa"] == "" {
		t.Fatalf("built-in rows = %v", rows)
	}
	if again := read(t, member, defaultToolset); !reflect.DeepEqual(again, mine) {
		t.Fatalf("default toolset with every built-in row present = %v", slugs(again))
	}

	// It matches, byte for byte, an agent that the member gave web search.
	out := call(t, member, http.MethodPost, "/agents", `{"name":"Web","model_name":"test-model"}`, 201)
	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(out.Body.Bytes(), &created); err != nil || created.ID == "" {
		t.Fatalf("no agent id: %v", err)
	}
	call(t, member, http.MethodPut, "/agents/"+created.ID+"/connectors/"+rows["exa"], `{}`, 200)
	if agentSet := read(t, member, "/internal/agents/"+created.ID+"/toolset"); !reflect.DeepEqual(agentSet, mine) {
		t.Fatalf("agent with web search = %v, default = %v", agentSet, mine)
	}

	// Connectors people add themselves are not part of it, shared ones and one that claims a built-in's key included.
	for _, c := range []struct {
		owner, slug, visibility string
		key                     *string
	}{
		{member, "linear", auth.Personal, nil},
		{owner, "notion", auth.Org, nil},
		{member, "lookalike", auth.Personal, ptr("exa")},
	} {
		now := common.UTC()
		if err := db.MCPConnector.Create().SetID(common.UID()).SetOwnerUserID(c.owner).SetName(c.slug).SetSlug(c.slug).
			SetURL("https://" + c.slug + ".example.com/mcp").SetTransport("streamable_http").SetAuthType("oauth2").
			SetIsBuiltin(false).SetNillableBuiltinKey(c.key).SetVisibility(c.visibility).SetOrganizationID(org).
			SetCreatedAt(now).SetUpdatedAt(now).Exec(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if again := read(t, member, defaultToolset); !reflect.DeepEqual(again, mine) {
		t.Fatalf("added connectors changed the default toolset: %v", slugs(again))
	}

	// "default" is no stored agent: nothing public reads or changes it, and it gets no credential.
	call(t, member, http.MethodGet, "/agents/default", "", 404)
	call(t, member, http.MethodGet, "/agents/default/connectors", "", 404)
	call(t, member, http.MethodPut, "/agents/default/connectors/"+mine.Connections[0]["connector_id"].(string), `{}`, 404)
	call(t, member, http.MethodPost, "/internal/mcp-gateway/agents/default/connectors/"+
		mine.Connections[0]["connector_id"].(string)+"/credential", `{"url":"https://example.com/mcp"}`, 404)

	// Web search the deployment no longer offers leaves the default agent with no connector at all.
	offered.Store([]string{"calendar", "documents"})
	without := read(t, member, defaultToolset)
	if len(without.Connections) != 0 || len(without.Missing) != 0 {
		t.Fatalf("default toolset after removing exa = %v (missing %v)", slugs(without), without.Missing)
	}

	// An unreachable gateway keeps the web search row a user has (it serves no tool it does not host) and
	// creates none. Documents, calendar and the member's own connectors stay out here too, with nothing to prompt for.
	down.Store(true)
	degraded := read(t, member, defaultToolset)
	if got := slugs(degraded); !slices.Equal(got, []string{"exa"}) || len(degraded.Missing) != 0 {
		t.Fatalf("default toolset while the gateway is down = %v (missing %v)", got, degraded.Missing)
	}
	if got := slugs(read(t, newcomer, defaultToolset)); len(got) != 0 {
		t.Fatalf("a new user's default toolset while the gateway is down = %v", got)
	}
}
