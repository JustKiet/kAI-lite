package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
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
	"sync/atomic"
	"testing"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/catalog"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpcredential"
	skilldb "github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/skill"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/database"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/skill"
	"github.com/golang-jwt/jwt/v5"
)

type testResolver map[string]auth.PrincipalRecord

func ptr[T any](v T) *T { return &v }

func (p testResolver) BySubject(ctx context.Context, id string) (auth.PrincipalRecord, error) {
	return p.ByUserID(ctx, id)
}
func (p testResolver) ByUserID(_ context.Context, id string) (auth.PrincipalRecord, error) {
	if item, ok := p[id]; ok {
		return item, nil
	}
	return auth.PrincipalRecord{}, auth.ErrNotFound
}

func agentTestDB(t *testing.T, dsn string) *ent.Client {
	t.Helper()
	ctx := context.Background()
	admin, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	name := "test_agent_" + strings.ReplaceAll(common.UID(), "-", "")
	if _, err := admin.ExecContext(ctx, "CREATE SCHEMA "+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = admin.ExecContext(ctx, "DROP SCHEMA "+name+" CASCADE") })
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", name)
	u.RawQuery = q.Encode()
	db, err := database.Open(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestAgentHTTPAgainstPostgresAndS3(t *testing.T) {
	dsn, endpoint := os.Getenv("AGENT_TEST_DATABASE_URL"), os.Getenv("AGENT_TEST_S3_ENDPOINT")
	if dsn == "" || endpoint == "" {
		t.Skip("Set AGENT_TEST_DATABASE_URL and AGENT_TEST_S3_ENDPOINT to run the integration test")
	}
	ctx := context.Background()
	db := agentTestDB(t, dsn)
	storage, err := skill.NewStorage(endpoint, endpoint, endpoint, os.Getenv("AGENT_TEST_S3_BUCKET"), "us-east-1", os.Getenv("AGENT_TEST_S3_ACCESS_KEY"), os.Getenv("AGENT_TEST_S3_SECRET_KEY"))
	if err != nil {
		t.Fatal(err)
	}
	if err := storage.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	if err := storage.ConfigureBucketCORS(ctx, []string{"http://localhost:1420"}); err != nil {
		t.Fatal(err)
	}
	owner, member := common.UID(), common.UID()
	t.Cleanup(func() { _ = storage.RemovePrefix(ctx, "users/"+owner+"/") })
	signer, err := auth.NewServiceIdentity("svc-agent-worker", strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	c, err := mcpconnector.NewConnectorConfig(base64.URLEncoding.EncodeToString(make([]byte, 32)), "http://localhost:8002", []string{"127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	gatewayKey := strings.Repeat("g", 32)
	gatewaySigner, err := auth.NewServiceIdentity("svc-mcp-gateway", gatewayKey)
	if err != nil {
		t.Fatal(err)
	}
	c.Gateway, err = mcpconnector.NewGatewayConfig(testGateway(t, gatewaySigner), gatewayKey, strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	org := common.UID()
	validator, bearer := testTokenValidator(t, owner)
	service := New(db, Config{
		Auth: auth.Authenticator{Tokens: validator, Identity: signer, Resolver: testResolver{
			owner:  {UserID: owner, OrganizationID: &org, OrgRole: ptr(auth.OrgAdmin)},
			member: {UserID: member, OrganizationID: &org, OrgRole: ptr(auth.Member)},
		}},
		Storage: storage, Catalog: catalog.NewCatalog("gpt-4o-mini"), Connectors: c, UploadLimit: 50 << 20,
		Origins: []string{"http://localhost:1420"},
	}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := service.Handler()
	call := func(t *testing.T, user, method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if user != "" {
			identity := signer
			if strings.HasPrefix(path, "/internal/mcp-gateway/") {
				identity = gatewaySigner
			}
			req.Header.Set(auth.IdentityHeader, identity.Mint(user))
		}
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, req)
		if out.Code != status {
			t.Fatalf("%s %s returned %d, want %d: %s", method, req.URL.Path, out.Code, status, out.Body.String())
		}
		return out
	}
	id := func(t *testing.T, res *httptest.ResponseRecorder, key string) string {
		t.Helper()
		var data map[string]any
		if err := json.Unmarshal(res.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		field, ok := data[key].(string)
		if !ok || field == "" {
			t.Fatalf("Response did not contain %s", key)
		}
		return field
	}

	preflight := httptest.NewRequest(http.MethodOptions, "/agents", nil)
	preflight.Header.Set("Origin", "http://localhost:1420")
	preflightResponse := httptest.NewRecorder()
	handler.ServeHTTP(preflightResponse, preflight)
	if preflightResponse.Code != http.StatusNoContent ||
		preflightResponse.Header().Get("Access-Control-Allow-Origin") != "http://localhost:1420" {
		t.Fatal("Agent route did not handle the browser preflight")
	}

	call(t, "", http.MethodGet, "/agents", "", 401)
	call(t, "", http.MethodHead, "/health", "", 200)
	call(t, "", http.MethodPut, "/health", "", 405)
	agentID := id(t, call(t, owner, http.MethodPost, "/agents", `{"name":"Research","model_name":"test-model","visibility":"ORG"}`, 201), "id")
	agentPath := "/agents/" + agentID
	call(t, member, http.MethodGet, agentPath, "", 200)
	bearerRequest := func(path string, expected int) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer "+bearer)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != expected {
			t.Fatalf("Bearer request for %s returned %d, want %d", path, rec.Code, expected)
		}
	}
	bearerRequest(agentPath, 200)
	bearerRequest("/internal"+agentPath+"/toolset", 403)
	call(t, member, http.MethodPatch, agentPath, `{"name":"Denied"}`, 403)
	call(t, owner, http.MethodPatch, agentPath, `{"name":"Updated","hidden_from_members":true}`, 200)
	call(t, member, http.MethodGet, agentPath, "", 404)
	if out := call(t, owner, http.MethodGet, "/agents", "", 200); strings.Contains(out.Body.String(), agentID) {
		t.Fatal("Hidden agent appeared in the normal listing")
	}
	if out := call(t, owner, http.MethodGet, "/agents?manageable=true", "", 200); !strings.Contains(out.Body.String(), agentID) {
		t.Fatal("Hidden agent did not appear in the management listing")
	}
	call(t, owner, http.MethodPatch, agentPath, `{"hidden_from_members":false}`, 200)

	t.Run("skill upload and bundle", func(t *testing.T) {
		formID := id(t, call(t, owner, http.MethodPost, "/skills", `{"name":"form-skill","display_name":"Form","description":"A form skill","instructions":"Original"}`, 201), "id")
		call(t, owner, http.MethodPatch, "/skills/"+formID, `{"instructions":"Revised"}`, 200)
		if out := call(t, owner, http.MethodGet, "/skills/"+formID, "", 200); !strings.Contains(out.Body.String(), "Revised") {
			t.Fatal("Updated skill did not return revised instructions")
		}
		upload := call(t, owner, http.MethodPost, "/skills/upload-url", "", 201)
		signed, uploadID := id(t, upload, "upload_url"), id(t, upload, "upload_id")
		data := new(bytes.Buffer)
		z := zip.NewWriter(data)
		for name, body := range map[string]string{
			"package/SKILL.md":                    "---\nname: zip-skill\ndescription: A zip skill\n---\n\nRead the sample.",
			"package/reference/example+notes.txt": "example content",
		} {
			writer, err := z.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := io.WriteString(writer, body); err != nil {
				t.Fatal(err)
			}
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		preflight, err := http.NewRequest(http.MethodOptions, signed, nil)
		if err != nil {
			t.Fatal(err)
		}
		preflight.Header.Set("Origin", "http://localhost:1420")
		preflight.Header.Set("Access-Control-Request-Method", "PUT")
		preflight.Header.Set("Access-Control-Request-Headers", "content-type")
		res, err := http.DefaultClient.Do(preflight)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode >= 300 || res.Header.Get("Access-Control-Allow-Origin") == "" {
			t.Fatalf("S3 preflight returned %d without usable CORS headers", res.StatusCode)
		}
		request, err := http.NewRequest(http.MethodPut, signed, data)
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Content-Type", "application/zip")
		res, err = http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("Presigned S3 PUT returned HTTP %d", res.StatusCode)
		}
		payload := `{"display_name":"ZIP package","upload_id":"` + uploadID + `"}`
		call(t, member, http.MethodPost, "/skills/confirm-upload", payload, 404)
		skillID := id(t, call(t, owner, http.MethodPost, "/skills/confirm-upload", payload, 201), "id")
		retry := id(t, call(t, owner, http.MethodPost, "/skills/confirm-upload", payload, 201), "id")
		if skillID != retry {
			t.Fatal("Confirming an upload twice returned different skills")
		}
		skillRow, err := db.Skill.Query().Where(skilldb.IDEQ(skillID)).Only(ctx)
		if err != nil {
			t.Fatal(err)
		}
		blobPrefix := skillRow.BlobPrefix
		call(t, owner, http.MethodGet, "/skills/"+skillID+"/files", "", 200)
		fileURL := id(t, call(t, owner, http.MethodGet, "/skills/"+skillID+"/files/reference/example%2Bnotes.txt", "", 200), "url")
		checkDownload(t, fileURL)
		call(t, member, http.MethodPost, agentPath+"/skills/"+skillID, "", 403)
		call(t, owner, http.MethodPost, agentPath+"/skills/"+skillID, "", 201)
		bundle := call(t, member, http.MethodGet, agentPath+"/skills/bundle", "", 200)
		var files []struct{ Files []map[string]string }
		if err := json.Unmarshal(bundle.Body.Bytes(), &files); err != nil || len(files) != 1 || len(files[0].Files) != 2 {
			t.Fatalf("Invalid skill bundle: %v", err)
		}
		for _, file := range files[0].Files {
			if file["rel_path"] == "reference/example+notes.txt" {
				checkDownload(t, file["url"])
			}
		}
		call(t, owner, http.MethodDelete, "/skills/"+skillID, "", 204)
		call(t, owner, http.MethodGet, "/skills/"+skillID, "", 404)
		call(t, owner, http.MethodPost, "/skills/confirm-upload", payload, 404)
		cleanupCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		done := make(chan struct{})
		go func() {
			defer close(done)
			service.RunBlobCleanup(cleanupCtx)
		}()
		defer func() {
			cancel()
			<-done
		}()
		for {
			exists, err := storage.Exists(cleanupCtx, blobPrefix+"reference/example+notes.txt")
			if err != nil {
				t.Fatal(err)
			}
			if !exists {
				break
			}
			time.Sleep(25 * time.Millisecond)
		}
	})

	t.Run("connector toolset and per-user credentials", func(t *testing.T) {
		const connectorURL = "http://127.0.0.1/header-connector"
		out := call(t, owner, http.MethodPost, "/mcp-connectors", `{"name":"Local connector","url":"`+connectorURL+
			`","auth_type":"header","header_name":"X-Test-Key","header_prefix":"","secret":"example-secret","visibility":"ORG"}`, 201)
		connectorID := id(t, out, "id")
		if strings.Contains(out.Body.String(), "example-secret") || !strings.Contains(out.Body.String(), `"name":"echo"`) ||
			!strings.Contains(out.Body.String(), `"input_schema":{"type":"object"}`) {
			t.Fatal("Public connector response leaked a secret or omitted discovered tools")
		}
		row, err := db.MCPCredential.Query().Where(mcpcredential.McpConnectorIDEQ(connectorID)).
			Select(mcpcredential.FieldSecretEncrypted).Only(ctx)
		if err != nil || len(row.SecretEncrypted) == 0 || bytes.Contains(row.SecretEncrypted, []byte("example-secret")) {
			t.Fatalf("Connector credential is not encrypted at rest: %v", err)
		}
		call(t, owner, http.MethodPost, "/mcp-connectors", `{"name":"Local connector","url":"`+connectorURL+`","auth_type":"header"}`, 409)
		linkPath := agentPath + "/connectors/" + connectorID
		link := call(t, owner, http.MethodPut, linkPath, `{"enabled_tools":["first"]}`, 200)
		replaced := call(t, owner, http.MethodPut, linkPath, `{"enabled_tools":["echo"]}`, 200)
		if id(t, link, "created_at") != id(t, replaced, "created_at") {
			t.Fatal("Updating a connector link changed its creation timestamp")
		}
		toolsetPath := "/internal" + agentPath + "/toolset"
		tools := call(t, owner, http.MethodGet, toolsetPath, "", 200)
		if !strings.Contains(tools.Body.String(), `"enabled_tools":["echo"]`) || strings.Contains(tools.Body.String(), connectorURL) {
			t.Fatal("Worker toolset did not preserve its allowlist or exposed a credential")
		}
		missing := call(t, member, http.MethodGet, toolsetPath, "", 200)
		if !strings.Contains(missing.Body.String(), "Not connected yet.") {
			t.Fatal("Worker toolset failed to report the member's missing credential")
		}
		path := "/internal/mcp-gateway" + agentPath + "/connectors/" + connectorID + "/credential"
		body := `{"url":"` + connectorURL + `"}`
		call(t, member, http.MethodPost, path, body, 409)
		call(t, owner, http.MethodPost, path, `{"url":"http://127.0.0.1/other"}`, 409)
		grant := call(t, owner, http.MethodPost, path, body, 200)
		if id(t, grant, "header_value") != "example-secret" {
			t.Fatal("Gateway did not receive the acting user's connector credential")
		}
		call(t, owner, http.MethodPost, agentPath+"/duplicate", "", 201)
		for range 2 {
			list := call(t, owner, http.MethodGet, "/mcp-connectors", "", 200)
			if strings.Count(list.Body.String(), `"slug":"local-builtin"`) != 1 {
				t.Fatal("Listing should provision exactly one built-in connector")
			}
		}
		list := call(t, owner, http.MethodGet, "/mcp-connectors", "", 200)
		var entries []struct{ ID, Slug, URL string }
		if err := json.Unmarshal(list.Body.Bytes(), &entries); err != nil {
			t.Fatal(err)
		}
		for _, entry := range entries {
			if entry.Slug != "local-builtin" {
				continue
			}
			if err := db.MCPConnector.UpdateOneID(entry.ID).SetURL("http://old-service/mcp").ClearToolsCache().Exec(ctx); err != nil {
				t.Fatal(err)
			}
			call(t, owner, http.MethodGet, "/mcp-connectors", "", 200)
			row, err := db.MCPConnector.Get(ctx, entry.ID)
			if err != nil || row.URL != entry.URL || len(row.ToolsCache) != 1 {
				t.Fatalf("Built-in connector did not migrate in place: %v", err)
			}
		}
	})

	t.Run("OAuth discovery, callback and refresh", func(t *testing.T) {
		var exchanged atomic.Int32
		var pkce atomic.Value
		target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			originURL := "http://" + r.Host
			switch r.URL.Path {
			case "/mcp":
				w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="`+originURL+`/.well-known/oauth-protected-resource/mcp"`)
				w.WriteHeader(401)
			case "/.well-known/oauth-protected-resource/mcp":
				httpapi.Respond(w, 200, map[string]any{"resource": originURL + "/mcp", "authorization_servers": []string{originURL}})
			case "/.well-known/oauth-authorization-server":
				httpapi.Respond(w, 200, map[string]any{"issuer": originURL, "authorization_endpoint": originURL + "/authorize", "token_endpoint": originURL + "/token", "registration_endpoint": originURL + "/register", "scopes_supported": []string{"read"}})
			case "/register":
				httpapi.Respond(w, 201, map[string]string{"client_id": "local-client"})
			case "/token":
				if err := r.ParseForm(); err != nil || r.Form.Get("client_id") != "local-client" || r.Form.Get("resource") != originURL+"/mcp" {
					w.WriteHeader(400)
					return
				}
				exchanged.Add(1)
				if r.Form.Get("grant_type") == "refresh_token" && r.Form.Get("refresh_token") == "local-refresh" {
					httpapi.Respond(w, 200, map[string]any{"access_token": "local-renewed", "expires_in": 3600})
					return
				}
				sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
				if base64.RawURLEncoding.EncodeToString(sum[:]) != pkce.Load() {
					w.WriteHeader(400)
					return
				}
				httpapi.Respond(w, 200, map[string]any{"access_token": "local-token", "refresh_token": "local-refresh", "expires_in": 3600})
			default:
				w.WriteHeader(404)
			}
		}))
		t.Cleanup(target.Close)
		connID := id(t, call(t, owner, http.MethodPost, "/mcp-connectors", `{"name":"Local OAuth","url":"`+target.URL+`/mcp","auth_type":"oauth2"}`, 201), "id")
		authURL := id(t, call(t, owner, http.MethodPost, "/mcp-connectors/"+connID+"/oauth/start", "", 200), "authorize_url")
		authorize, err := url.Parse(authURL)
		if err != nil {
			t.Fatal(err)
		}
		pkce.Store(authorize.Query().Get("code_challenge"))
		callback := "/mcp-connectors/oauth/callback?state=" + url.QueryEscape(authorize.Query().Get("state")) + "&code=local-code&iss=" + url.QueryEscape(target.URL)
		call(t, "", http.MethodGet, callback, "", 200)
		call(t, "", http.MethodGet, callback, "", 400)
		call(t, owner, http.MethodPut, agentPath+"/connectors/"+connID, `{}`, 200)
		path := "/internal/mcp-gateway" + agentPath + "/connectors/" + connID + "/credential"
		if grant := id(t, call(t, owner, http.MethodPost, path, `{"url":"`+target.URL+`/mcp"}`, 200), "header_value"); grant != "Bearer local-token" {
			t.Fatal("OAuth callback did not store the access token")
		}
		if grant := id(t, call(t, owner, http.MethodPost, path, `{"url":"`+target.URL+`/mcp","refresh":true}`, 200), "header_value"); grant != "Bearer local-renewed" || exchanged.Load() != 2 {
			t.Fatal("Refresh did not return the renewed token or callback replay was accepted")
		}
	})
}

func testGateway(t *testing.T, identity *auth.ServiceIdentity) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, err := identity.Verify(r.Header.Get(auth.IdentityHeader))
		if err != nil || claims.Service != "svc-agent-mgmt" || claims.UserID == nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		tools := []map[string]any{{"name": "echo", "input_schema": map[string]string{"type": "object"}}}
		switch r.URL.Path {
		case "/internal/builtins":
			httpapi.Respond(w, 200, map[string]any{"builtins": []map[string]any{
				{"key": "local-builtin", "name": "Local builtin", "tools": tools},
			}})
		case "/internal/inspect":
			var body struct {
				URL        string `json:"url"`
				Credential struct {
					Value string `json:"header_value"`
				} `json:"credential"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if body.Credential.Value == "example-secret" {
				httpapi.Respond(w, 200, map[string]any{"ok": true, "initialized": true, "server_name": "Local test", "tools": tools})
				return
			}
			base := strings.TrimSuffix(body.URL, "/mcp")
			challenge := `Bearer resource_metadata="` + base + `/.well-known/oauth-protected-resource/mcp"`
			httpapi.Respond(w, 200, map[string]any{"ok": false, "status_code": 401, "challenge": challenge})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	return server.URL
}

func checkDownload(t *testing.T, address string) {
	t.Helper()
	res, err := http.Get(address)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	content, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != 200 || string(content) != "example content" {
		t.Fatalf("Presigned GET did not return the imported file: HTTP %d, %v", res.StatusCode, err)
	}
}

func testTokenValidator(t *testing.T, subject string) (*auth.TokenValidator, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		httpapi.Respond(w, 200, map[string]any{"keys": []map[string]string{{"kid": "test", "kty": "RSA",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes())}}})
	}))
	t.Cleanup(jwks.Close)
	const issuer = "https://auth.kai.test:9000"
	validator, err := auth.NewTokenValidator(issuer, "test-client", "kai-api", jwks.URL)
	if err != nil {
		t.Fatal(err)
	}
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{"sub": subject, "iss": issuer, "aud": []string{"kai-api"},
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(), "jti": "fixture", "client_id": "test-client", "scp": []string{"openid"}})
	token.Header["kid"] = "test"
	token.Header["typ"] = "at+jwt"
	encoded, err := token.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return validator, encoded
}
