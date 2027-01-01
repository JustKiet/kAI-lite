package mcpconnector

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpcredential"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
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

func (s *Service) inspectConnector(ctx context.Context, c connector, user, secret string) probeResult {
	result := probeResult{Status: "unreachable", SuggestedAuth: "none", Tools: []toolInfo{}, started: common.UTC()}
	gateway := s.cfg.Connectors.Gateway
	if gateway == nil {
		result.Error = ptr("MCP gateway is not configured")
		return result
	}
	ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	address, name, value := gateway.toolURL(), "", ""
	if !c.Builtin {
		target, err := s.cfg.Connectors.policy.target(common.Value(c.URL))
		if err != nil {
			result.Status, result.Error = "error", ptr("Connector address is not permitted")
			return result
		}
		address = target.String()
		if slug := suggestConnectorHost(target); slug != "" {
			result.Slug = ptr(slug)
		}
		if secret != "" {
			var prefix string
			name, prefix = c.headers()
			if common.Value(c.AuthType) == "oauth2" {
				name, prefix = "Authorization", "Bearer "
			}
			value = prefix + secret
		}
	}
	result.URL = ptr(address)
	inspected, err := gateway.inspect(ctx, c, user, address, name, value)
	if err != nil {
		result.Error = ptr("Could not reach the MCP gateway")
		return result
	}
	if !inspected.OK {
		return probeFailure(result, c, inspected.Initialized, inspected.Status, inspected.Challenge)
	}
	result.Server = inspected.Server
	if result.Server != nil {
		if slug := suggestSlug(*result.Server); slug != "" {
			result.Slug = ptr(slug)
		}
	}
	if inspected.Tools != nil {
		result.Tools = inspected.Tools
	}
	result.Status, result.OK = "ok", true
	return result
}

func probeFailure(result probeResult, c connector, initialized bool, status int, challenge string) probeResult {
	switch {
	case initialized:
		result.Status, result.Error = "error", ptr("Connector did not return its tools")
	case status == 401 || status == 403:
		result.Status, result.RequiresAuth, result.SuggestedAuth = "unauthorized", true, "header"
		if strings.Contains(strings.ToLower(challenge), "resource_metadata") || common.Value(c.AuthType) == "oauth2" {
			result.SuggestedAuth = "oauth2"
		}
		if matches := challengeScope.FindStringSubmatch(challenge); len(matches) > 1 {
			result.Scopes = strings.Fields(matches[1])
		}
		result.Error = ptr("Connector requires authorization")
	case status >= 400:
		result.Status, result.Error = "error", ptr("Connector rejected MCP initialization")
	default:
		result.Error = ptr("Could not initialize MCP connector")
	}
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
	if c.market() {
		return httpapi.Forbidden()
	}
	var secret string
	if common.Value(c.AuthType) != "none" && !c.Builtin {
		grant, err := s.credentialGrant(ctx, c.ID, p, false, nil)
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
