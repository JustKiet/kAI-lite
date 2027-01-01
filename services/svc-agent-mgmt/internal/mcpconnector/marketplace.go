package mcpconnector

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpcredential"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

type Marketplace struct {
	db     *sql.DB
	key    string
	client *http.Client
}

func NewMarketplace(db *sql.DB, key string) *Marketplace {
	if strings.TrimSpace(key) == "" {
		return nil
	}
	return &Marketplace{db, strings.TrimSpace(key), &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

var toolkitID = regexp.MustCompile("^[a-z0-9][a-z0-9_-]{0,54}$")
var remoteID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,200}$")
var upstreamFailure = httpapi.HTTPError{Status: 502, Message: "Composio request failed"}

func (c connector) market() bool {
	return c.Builtin && strings.HasPrefix(common.Value(c.BuiltinKey), "composio:")
}
func (c connector) kit() string { return strings.TrimPrefix(common.Value(c.BuiltinKey), "composio:") }

func (m *Marketplace) call(ctx context.Context, method, path string, in, out any) error {
	if m == nil {
		return httpapi.Conflict("Composio is not configured")
	}
	data, err := json.Marshal(in)
	if err != nil {
		return err
	}
	var body io.Reader
	if in != nil {
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://backend.composio.dev/api/v3/"+path, body)
	if err != nil {
		return upstreamFailure
	}
	req.Header.Set("x-api-key", m.key)
	req.Header.Set("Content-Type", "application/json")
	res, err := m.client.Do(req)
	if err != nil {
		return upstreamFailure
	}
	defer res.Body.Close()
	if res.StatusCode == 404 && method == "DELETE" {
		return nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return upstreamFailure
	}
	if out == nil {
		return nil
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 8<<20+1))
	if err != nil || len(b) > 8<<20 || json.Unmarshal(b, out) != nil {
		return upstreamFailure
	}
	return nil
}

type toolkit struct {
	Slug   string `json:"slug"`
	Name   string `json:"name"`
	Public bool   `json:"no_auth"`
	Meta   struct {
		Description string `json:"description"`
		Count       int    `json:"tools_count"`
	} `json:"meta"`
}

func (s *Service) catalog(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	q := r.URL.Query()
	params := url.Values{"limit": {"24"}, "include_deprecated": {"false"}}
	for _, k := range []string{"cursor", "search"} {
		if v := q.Get(k); v != "" {
			if len(v) > 1024 {
				return httpapi.Invalid("Invalid query")
			}
			params.Set(k, v)
		}
	}
	var page struct {
		Items []toolkit `json:"items"`
		Next  string    `json:"next_cursor"`
	}
	if err := s.cfg.Connectors.Market.call(r.Context(), "GET", "toolkits?"+params.Encode(), nil, &page); err != nil {
		return err
	}
	httpapi.Respond(w, 200, page)
	return nil
}

func (m *Marketplace) tools(ctx context.Context, slug string) ([]toolInfo, error) {
	params := url.Values{"toolkit_slug": {slug}, "limit": {"100"}, "toolkit_versions": {"latest"}, "include_deprecated": {"false"}}
	var tools []toolInfo
	seen := map[string]bool{}
	for i := 0; i < 20; i++ {
		var page struct {
			Items []struct {
				Slug, Name, Description, Version string
				Public                           bool `json:"no_auth"`
				Toolkit                          struct{ Slug string }
				Schema                           map[string]any `json:"input_parameters"`
			} `json:"items"`
			Next string `json:"next_cursor"`
		}
		if err := m.call(ctx, "GET", "tools?"+params.Encode(), nil, &page); err != nil {
			return nil, err
		}
		for _, t := range page.Items {
			if !strings.EqualFold(t.Toolkit.Slug, slug) || !remoteID.MatchString(t.Slug) || t.Schema == nil || t.Version == "" {
				continue
			}
			name := strings.TrimPrefix(t.Slug, strings.ToUpper(slug)+"_")
			if len(name) > 43 {
				name = fmt.Sprintf("%.32s_%x", name, sha256.Sum256([]byte(t.Slug)))[:43]
			}
			if name == "" || seen[name] {
				return nil, upstreamFailure
			}
			seen[name] = true
			tools = append(tools, toolInfo{Name: name, Title: t.Name, Description: t.Description, InputSchema: t.Schema, Remote: t.Slug, Version: t.Version, Public: t.Public})
		}
		if page.Next == "" {
			if len(tools) == 0 {
				return nil, httpapi.Conflict("No compatible tools found")
			}
			return tools, nil
		}
		params.Set("cursor", page.Next)
	}
	return nil, httpapi.Conflict("Toolkit exceeds the catalog limit")
}

func toolkitAuth(tools []toolInfo) string {
	for _, t := range tools {
		if !t.Public {
			return "oauth2"
		}
	}
	return "none"
}

func (s *Service) previewToolkit(w http.ResponseWriter, r *http.Request, _ auth.PrincipalRecord) error {
	slug := r.PathValue("toolkit")
	if !toolkitID.MatchString(slug) {
		return httpapi.Invalid("Invalid toolkit")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	tools, err := s.cfg.Connectors.Market.tools(ctx, slug)
	if err != nil {
		return err
	}
	items := make([]map[string]string, 0, len(tools))
	for _, tool := range tools {
		items = append(items, map[string]string{"name": tool.Name, "title": tool.Title, "description": tool.Description})
	}
	httpapi.Respond(w, 200, map[string]any{"tools": items, "auth_type": toolkitAuth(tools)})
	return nil
}

func (s *Service) install(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	slug := r.PathValue("toolkit")
	if !toolkitID.MatchString(slug) {
		return httpapi.Invalid("Invalid toolkit")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	m := s.cfg.Connectors.Market
	var kit toolkit
	if err := m.call(ctx, "GET", "toolkits/"+slug, nil, &kit); err != nil {
		return err
	}
	if kit.Slug != slug || kit.Name == "" {
		return upstreamFailure
	}
	tools, err := m.tools(ctx, slug)
	if err != nil {
		return err
	}
	now := common.UTC()
	kind := toolkitAuth(tools)
	prefix := fmt.Sprintf("cp-%.8s-%x", suggestSlug(slug), sha256.Sum256([]byte(slug)))[:19]
	row, err := s.db.MCPConnector.Create().SetID(common.UID()).SetOwnerUserID(p.UserID).SetName(kit.Name + " · Composio").SetSlug(prefix).SetDescription(kit.Meta.Description).SetURL(s.cfg.Connectors.Gateway.toolURL()).SetTransport("streamable_http").SetAuthType(kind).SetIsBuiltin(true).SetBuiltinKey("composio:" + slug).SetToolsCache(tools).SetToolsFetchedAt(now).SetVisibility(auth.Personal).SetCreatedAt(now).SetUpdatedAt(now).Save(ctx)
	if ent.IsConstraintError(err) {
		return httpapi.Conflict("Connector already installed")
	}
	if err != nil {
		return err
	}
	httpapi.Respond(w, 201, map[string]string{"id": row.ID, "auth_type": kind})
	return nil
}

func (s *Service) marketAccount(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct{ Action string }
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	ctx := r.Context()
	m := s.cfg.Connectors.Market
	if m == nil {
		return httpapi.Conflict("Composio is not configured")
	}
	reply := map[string]string{}
	err := withTx(s, ctx, func(db *ent.Client) error {
		row, err := db.MCPConnector.Query().Where(mcpconnector.IDEQ(r.PathValue("connector_id")), mcpconnector.OwnerUserIDEQ(p.UserID)).ForUpdate().Only(ctx)
		if err != nil {
			return httpapi.Missing("Connector")
		}
		c := connectorFromRow(row)
		if !c.market() {
			return httpapi.Forbidden()
		}
		cred, err := db.MCPCredential.Query().Where(mcpcredential.McpConnectorIDEQ(c.ID), mcpcredential.UserIDEQ(p.UserID)).Only(ctx)
		if err != nil && !ent.IsNotFound(err) {
			return err
		}
		var account string
		if cred != nil {
			account, err = s.cfg.Connectors.decrypt(cred.SecretEncrypted)
			if err != nil || !remoteID.MatchString(account) {
				return httpapi.Forbidden()
			}
		}
		switch input.Action {
		case "remove", "disconnect":
			if cred != nil {
				if err := m.call(ctx, "DELETE", "connected_accounts/"+account, nil, nil); err != nil {
					return err
				}
				if err := db.MCPCredential.DeleteOneID(cred.ID).Exec(ctx); err != nil {
					return err
				}
			}
			if input.Action == "remove" {
				return db.MCPConnector.DeleteOneID(c.ID).Exec(ctx)
			}
		case "start":
			if cred != nil || row.AuthType == "none" {
				return httpapi.Conflict("Disconnect first")
			}
			var session struct {
				ID string `json:"session_id"`
			}
			if err := m.call(ctx, "POST", "tool_router/session", map[string]any{"user_id": p.UserID, "toolkits": map[string]any{"enable": []string{c.kit()}}}, &session); err != nil {
				return err
			}
			if !remoteID.MatchString(session.ID) {
				return upstreamFailure
			}
			var link struct {
				URL string `json:"redirect_url"`
				ID  string `json:"connected_account_id"`
			}
			if err := m.call(ctx, "POST", "tool_router/session/"+session.ID+"/link", map[string]string{"toolkit": c.kit()}, &link); err != nil {
				return err
			}
			u, err := url.Parse(link.URL)
			if err != nil || u.Scheme != "https" || u.User != nil || !strings.HasSuffix(u.Hostname(), ".composio.dev") || !remoteID.MatchString(link.ID) {
				return upstreamFailure
			}
			enc, err := s.cfg.Connectors.encrypt(link.ID)
			if err != nil {
				return err
			}
			now := common.UTC()
			err = db.MCPCredential.Create().SetID(common.UID()).SetMcpConnectorID(c.ID).SetUserID(p.UserID).SetSecretEncrypted(enc).SetIsActive(false).SetStatus("pending").SetCreatedAt(now).SetUpdatedAt(now).Exec(ctx)
			reply["url"] = link.URL
			return err
		case "check":
			if cred == nil {
				return httpapi.Conflict("Connect first")
			}
			var status struct {
				ID, Status string
				Toolkit    struct{ Slug string }
				User       string `json:"user_id"`
				Disabled   bool   `json:"is_disabled"`
			}
			if err := m.call(ctx, "GET", "connected_accounts/"+account, nil, &status); err != nil {
				return err
			}
			active := status.ID == account && status.Status == "ACTIVE" && !status.Disabled && strings.EqualFold(status.Toolkit.Slug, c.kit()) && (status.User == "" || status.User == p.UserID)
			state := "pending"
			if active {
				state = "connected"
			}
			return db.MCPCredential.UpdateOneID(cred.ID).SetIsActive(active).SetStatus(state).SetUpdatedAt(common.UTC()).Exec(ctx)
		default:
			return httpapi.Invalid("Unknown action")
		}
		return nil
	})
	if err == nil {
		w.Header().Set("Cache-Control", "no-store")
		httpapi.Respond(w, 200, reply)
	}
	return err
}

// A link grants exactly the named tools from this installation. Never substitute
// another user's connection or interpret an empty grant as unrestricted access.
func marketTools(link connectorLink, user string) []toolInfo {
	c := link.Connector
	if !c.market() || c.OwnerID != user || len(link.Tools) == 0 {
		return nil
	}
	byName := map[string]toolInfo{}
	for _, t := range c.Tools {
		byName[t.Name] = t
	}
	var result []toolInfo
	for _, name := range link.Tools {
		t, ok := byName[name]
		if !ok || !remoteID.MatchString(t.Remote) || t.Version == "" {
			return nil
		}
		result = append(result, t)
		delete(byName, name)
	}
	return result
}

func (s *Service) executeMarket(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	m := s.cfg.Connectors.Market
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil || m == nil || !s.cfg.Connectors.Gateway.verifyRead(r, body) {
		return httpapi.Forbidden()
	}
	var input struct {
		Name      string
		Arguments map[string]json.RawMessage
	}
	if json.Unmarshal(body, &input) != nil || input.Arguments == nil {
		return httpapi.Invalid("Invalid tool arguments")
	}
	agentID := r.PathValue("agent_id")
	if agentID == defaultAgentID {
		return httpapi.Forbidden()
	}
	links, err := s.toolsetLinks(ctx, agentID, p)
	if err != nil {
		return err
	}
	for _, link := range links {
		c := link.Connector
		if c.ID != r.PathValue("connector_id") {
			continue
		}
		for _, t := range marketTools(link, p.UserID) {
			if t.Name != input.Name {
				continue
			}
			payload := map[string]any{"user_id": p.UserID, "version": t.Version, "arguments": input.Arguments, "allow_tracing": false}
			if common.Value(c.AuthType) != "none" {
				cred, err := s.db.MCPCredential.Query().Where(mcpcredential.McpConnectorIDEQ(c.ID), mcpcredential.UserIDEQ(p.UserID), mcpcredential.IsActiveEQ(true)).Only(ctx)
				if err != nil {
					return httpapi.Forbidden()
				}
				account, err := s.cfg.Connectors.decrypt(cred.SecretEncrypted)
				if err != nil || !remoteID.MatchString(account) {
					return httpapi.Forbidden()
				}
				payload["connected_account_id"] = account
			} else if !t.Public {
				return httpapi.Forbidden()
			}
			// Share the gateway nonce ledger with Sheets. The signature binds the full path and body.
			_, err = m.db.ExecContext(ctx, `WITH expired AS (DELETE FROM sheets_requests WHERE expires_at<=now()) INSERT INTO sheets_requests VALUES($1,now()+interval '1 minute')`, r.Header.Get("X-Sheets-Nonce"))
			if err != nil {
				return httpapi.Forbidden()
			}
			var result struct {
				Successful bool
				Data       json.RawMessage
			}
			if err := m.call(ctx, "POST", "tools/execute/"+t.Remote, payload, &result); err != nil {
				return err
			}
			if !result.Successful {
				return upstreamFailure
			}
			httpapi.Respond(w, 200, map[string]any{"data": result.Data})
			return nil
		}
	}
	return httpapi.Forbidden()
}
