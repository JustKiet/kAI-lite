package mcpconnector

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpcredential"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type probeResult struct {
	Status        string     `json:"status"`
	OK            bool       `json:"ok"`
	RequiresAuth  bool       `json:"requires_auth"`
	SuggestedAuth string     `json:"suggested_auth_type"`
	Slug          *string    `json:"suggested_slug"`
	Server        *string    `json:"server_name"`
	URL           *string    `json:"canonical_url"`
	Scopes        []string   `json:"oauth_scopes"`
	Tools         []toolInfo `json:"tools"`
	Error         *string    `json:"error"`
	started       time.Time
}

type observeChallenge struct {
	http.RoundTripper
	mu        sync.Mutex
	status    int
	challenge string
}

func (o *observeChallenge) RoundTrip(r *http.Request) (*http.Response, error) {
	res, err := o.RoundTripper.RoundTrip(r)
	if err == nil && res.StatusCode >= 400 {
		o.mu.Lock()
		defer o.mu.Unlock()
		o.status = res.StatusCode
		o.challenge = res.Header.Get("WWW-Authenticate")
	}
	return res, err
}

func (s *Service) inspectConnector(ctx context.Context, c connector, user, secret string) probeResult {
	started := common.UTC()
	result := probeResult{Status: "unreachable", SuggestedAuth: "none", Tools: []toolInfo{}, started: started}
	timeout := 12 * time.Second
	if c.Builtin {
		timeout = 5 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	policy := s.cfg.Connectors.policy
	var u *url.URL
	var err error
	name, valueToSend := "", ""
	if c.Builtin {
		u, err = policy.parse(s.builtinURL(c))
		name, valueToSend = auth.IdentityHeader, s.cfg.Connectors.Identity.Mint(user)
	} else {
		u, err = policy.check(ctx, common.Value(c.URL))
		if secret != "" {
			var prefix string
			name, prefix = c.headers()
			if common.Value(c.AuthType) == "oauth2" {
				name, prefix = "Authorization", "Bearer "
			}
			valueToSend = prefix + secret
		}
	}
	if err != nil {
		result.Status, result.Error = "error", ptr("Connector address is not permitted")
		return result
	}
	result.URL = ptr(u.String())
	result.Slug = ptr(suggestConnectorHost(u))
	if *result.Slug == "" {
		result.Slug = nil
	}
	client := policy.client(u, name, valueToSend, c.Builtin)
	observer := &observeChallenge{RoundTripper: client.Transport}
	client.Transport = observer
	var transport mcp.Transport = &mcp.StreamableClientTransport{Endpoint: u.String(), HTTPClient: client, MaxRetries: -1, DisableStandaloneSSE: true, MaxEventSize: 1 << 20}
	if common.Value(c.Transport) == "sse" {
		transport = &mcp.SSEClientTransport{Endpoint: u.String(), HTTPClient: client, MaxEventSize: 1 << 20}
	}
	session, err := mcp.NewClient(&mcp.Implementation{Name: "kAI Desktop", Version: "1"}, nil).Connect(ctx, transport, nil)
	if err != nil {
		observer.mu.Lock()
		defer observer.mu.Unlock()
		if observer.status == 401 || observer.status == 403 {
			result.Status, result.RequiresAuth, result.SuggestedAuth = "unauthorized", true, "header"
			challenge := strings.ToLower(observer.challenge)
			if strings.Contains(challenge, "resource_metadata") || common.Value(c.AuthType) == "oauth2" {
				result.SuggestedAuth = "oauth2"
			}
			if matches := challengeScope.FindStringSubmatch(observer.challenge); len(matches) > 1 {
				result.Scopes = strings.Fields(matches[1])
			}
			result.Error = ptr("Connector requires authorization")
		} else if observer.status >= 400 {
			result.Status, result.Error = "error", ptr("Connector rejected MCP initialization")
		} else {
			result.Error = ptr("Could not initialize MCP connector")
		}
		return result
	}
	defer session.Close()
	if initialized := session.InitializeResult(); initialized != nil && initialized.ServerInfo != nil {
		result.Server = ptr(initialized.ServerInfo.Name)
		if slug := suggestSlug(*result.Server); slug != "" {
			result.Slug = ptr(slug)
		}
	}
	for tool, err := range session.Tools(ctx, nil) {
		if err != nil {
			result.Status, result.Error = "error", ptr("Connector did not return its tools")
			return result
		}
		result.Tools = append(result.Tools, toolInfo{
			Name: tool.Name, Title: tool.Title, Description: tool.Description, InputSchema: tool.InputSchema,
		})
		if len(result.Tools) >= 1024 {
			break
		}
	}
	result.Status, result.OK = "ok", true
	return result
}

func suggestConnectorHost(u *url.URL) string {
	for label := range strings.SplitSeq(u.Hostname(), ".") {
		switch label {
		case "mcp", "api", "www", "app", "server":
			continue
		default:
			return suggestSlug(label)
		}
	}
	return ""
}

func (s *Service) probeConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		connectorFields
		Secret string `json:"secret"`
	}
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	if err := s.validateConnector(r.Context(), &input.connectorFields); err != nil {
		return err
	}
	if len(input.Secret) > 8192 || !validHeaderValue(input.Secret) || (input.Secret != "" && common.Value(input.AuthType) != "header") {
		return httpapi.Invalid("Invalid probe credential")
	}
	httpapi.Respond(w, 200, s.inspectConnector(r.Context(), connector{connectorFields: input.connectorFields}, p.UserID, input.Secret))
	return nil
}

func (s *Service) testConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	c, err := s.requireConnector(ctx, s.db, r.PathValue("connector_id"), p, false)
	if err != nil {
		return err
	}
	var secret string
	if common.Value(c.AuthType) != "none" && !c.Builtin {
		grant, err := s.credentialGrant(ctx, c.ID, p, false)
		if err == nil {
			secret = grant.secret
		} else {
			var problem httpapi.HTTPError
			if !errors.As(err, &problem) || problem.Status != 409 {
				return err
			}
		}
	}
	result := s.inspectConnector(ctx, c, p.UserID, secret)
	if err := s.recordProbe(ctx, &c, p.UserID, result); err != nil {
		return err
	}
	httpapi.Respond(w, 200, result)
	return nil
}

func (s *Service) recordProbe(ctx context.Context, c *connector, user string, result probeResult) error {
	return withTx(s, ctx, func(tx *ent.Client) error {
		row, err := tx.MCPConnector.Query().Where(mcpconnector.IDEQ(c.ID), mcpconnector.UpdatedAtEQ(c.UpdatedAt)).
			ForUpdate().Only(ctx)
		if ent.IsNotFound(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if result.OK && (row.ToolsFetchedAt == nil || !row.ToolsFetchedAt.After(result.started)) {
			if err := tx.MCPConnector.UpdateOneID(c.ID).
				SetToolsCache(result.Tools).SetToolsFetchedAt(result.started).Exec(ctx); err != nil {
				return err
			}
			c.Tools, c.Fetched = result.Tools, &result.started
		}
		if c.Builtin || common.Value(c.AuthType) == "none" {
			return nil
		}
		update := tx.MCPCredential.Update().Where(
			mcpcredential.McpConnectorIDEQ(c.ID), mcpcredential.UserIDEQ(user),
			mcpcredential.UpdatedAtLTE(result.started), mcpcredential.IsActiveEQ(true),
		).SetStatus(result.Status).SetLastCheckedAt(result.started).SetUpdatedAt(result.started)
		if result.Error == nil {
			update.ClearLastError()
		} else {
			update.SetLastError(*result.Error)
		}
		return update.Exec(ctx)
	})
}

func (s *Service) shouldProbeBuiltin(address string) bool {
	s.builtinMu.Lock()
	defer s.builtinMu.Unlock()
	if time.Now().Before(s.builtinRetry[address]) {
		return false
	}
	s.builtinRetry[address] = time.Now().Add(5 * time.Second)
	return true
}

func (s *Service) noteBuiltinProbe(address string, success bool) {
	s.builtinMu.Lock()
	defer s.builtinMu.Unlock()
	if success {
		delete(s.builtinRetry, address)
	} else {
		s.builtinRetry[address] = time.Now().Add(time.Minute)
	}
}
