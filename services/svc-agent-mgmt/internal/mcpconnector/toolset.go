package mcpconnector

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/agent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/agentmcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/mcpconnector"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

type connectorLink struct {
	Connector connector `json:"connector"`
	Tools     []string  `json:"enabled_tools"`
	CreatedAt time.Time `json:"created_at"`
}

func connectorLinks(ctx context.Context, db *ent.Client, id string) ([]connectorLink, error) {
	rows, err := db.AgentMCPConnector.Query().Where(agentmcpconnector.AgentConfigIDEQ(id)).
		Order(agentmcpconnector.ByConnectorField(mcpconnector.FieldSlug), agentmcpconnector.ByMcpConnectorID()).
		WithConnector().All(ctx)
	if err != nil {
		return nil, err
	}
	links := make([]connectorLink, 0, len(rows))
	for _, row := range rows {
		if c := row.Edges.Connector; c != nil {
			links = append(links, connectorLink{connectorFromRow(c), row.EnabledTools, row.CreatedAt})
		}
	}
	return links, nil
}

func putConnectorLink(ctx context.Context, db *ent.Client, agentID, connectorID string, tools []string) (time.Time, error) {
	create := db.AgentMCPConnector.Create().SetAgentConfigID(agentID).SetMcpConnectorID(connectorID).SetCreatedAt(common.UTC())
	if tools != nil {
		create.SetEnabledTools(tools)
	}
	err := create.OnConflictColumns(agentmcpconnector.FieldAgentConfigID, agentmcpconnector.FieldMcpConnectorID).
		Update(func(u *ent.AgentMCPConnectorUpsert) {
			if tools == nil {
				u.ClearEnabledTools()
			} else {
				u.UpdateEnabledTools()
			}
		}).Exec(ctx)
	if err != nil {
		return time.Time{}, err
	}
	row, err := db.AgentMCPConnector.Query().
		Where(agentmcpconnector.AgentConfigIDEQ(agentID), agentmcpconnector.McpConnectorIDEQ(connectorID)).
		Select(agentmcpconnector.FieldCreatedAt).Only(ctx)
	if err != nil {
		return time.Time{}, err
	}
	return row.CreatedAt, nil
}

func (s *Service) copyConnectors(ctx context.Context, db *ent.Client, from, to string, p auth.PrincipalRecord) error {
	links, err := connectorLinks(ctx, db, from)
	if err != nil {
		return err
	}
	for _, link := range links {
		c := link.Connector
		if !auth.CanSee(c.Scope.Resource(c.OwnerID), p) {
			continue
		}
		if _, err := putConnectorLink(ctx, db, to, c.ID, link.Tools); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) listAgentConnectors(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	a, err := agent.Require(ctx, s.db, r.PathValue("agent_id"), p, false)
	if err != nil {
		return err
	}
	links, err := connectorLinks(ctx, s.db, a.ID)
	if err != nil {
		return err
	}
	out := make([]map[string]any, 0, len(links))
	for _, l := range links {
		if l.Connector.market() && l.Connector.OwnerID != p.UserID {
			continue
		}
		cred, err := credentialFor(ctx, s.db, l.Connector.ID, p.UserID)
		if err != nil {
			return err
		}
		out = append(out, map[string]any{"connector": l.Connector.response(p, cred), "enabled_tools": l.Tools, "created_at": l.CreatedAt})
	}
	httpapi.Respond(w, 200, out)
	return nil
}

func (s *Service) attachConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		Tools []string `json:"enabled_tools"`
	}
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	ctx := r.Context()
	var c connector
	var created time.Time
	err := withTx(s, ctx, func(tx *ent.Client) error {
		a, err := agent.Require(ctx, tx, r.PathValue("agent_id"), p, true)
		if err != nil {
			return err
		}
		c, err = s.requireConnector(ctx, tx, r.PathValue("connector_id"), p, false)
		if err != nil {
			return err
		}
		if c.Builtin && common.Value(c.BuiltinKey) == "sheets" {
			g := s.cfg.Connectors.Sheets
			if !g.allowed(p.UserID) || a.ID == defaultAgentID {
				return httpapi.Forbidden()
			}
			if input.Tools == nil {
				input.Tools = []string{sheetTool}
			}
			if len(input.Tools) != 1 || input.Tools[0] != sheetTool {
				return httpapi.Invalid("Select only read_range")
			}
		}
		if c.market() && (a.ID == defaultAgentID || input.Tools == nil || (len(input.Tools) > 0 && len(marketTools(connectorLink{Connector: c, Tools: input.Tools}, p.UserID)) == 0)) {
			return httpapi.Invalid("Select individual marketplace tools")
		}
		created, err = putConnectorLink(ctx, tx, a.ID, c.ID, input.Tools)
		return err
	})
	if err != nil {
		return err
	}
	cred, err := credentialFor(ctx, s.db, c.ID, p.UserID)
	if err == nil {
		httpapi.Respond(w, 200, map[string]any{"connector": c.response(p, cred), "enabled_tools": input.Tools, "created_at": created})
	}
	return err
}

func (s *Service) detachConnector(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	err := withTx(s, ctx, func(tx *ent.Client) error {
		a, err := agent.Require(ctx, tx, r.PathValue("agent_id"), p, true)
		if err != nil {
			return err
		}
		_, err = tx.AgentMCPConnector.Delete().Where(
			agentmcpconnector.AgentConfigIDEQ(a.ID), agentmcpconnector.McpConnectorIDEQ(r.PathValue("connector_id")),
		).Exec(ctx)
		return err
	})
	if err == nil {
		httpapi.Respond(w, 204, nil)
	}
	return err
}

type connection struct {
	Schemas    []toolInfo `json:"schemas,omitempty"`
	ID         string     `json:"connector_id"`
	Slug       string     `json:"slug"`
	Name       string     `json:"name"`
	URL        string     `json:"url"`
	Transport  string     `json:"transport"`
	Auth       string     `json:"auth"`
	BuiltinKey string     `json:"builtin_key,omitempty"`
	Tools      []string   `json:"enabled_tools"`
}
type connectorPrompt struct {
	ID        string `json:"connector_id"`
	Name      string `json:"name"`
	Slug      string `json:"slug"`
	Auth      string `json:"auth_type"`
	Reason    string `json:"reason"`
	ToolCount int    `json:"tool_count"`
}

// defaultAgentID names the agent a run without one answers as. Stored agents
// have generated UUIDs, so none can take the name. The worker sends it too.
const defaultAgentID = "default"

// defaultAgentBuiltins are the only built-in connectors the default agent uses,
// by key: web search. It has no documents or calendar tools, because a run that
// can read private documents or the calendar should not also be able to send
// queries to a third-party search service: an instruction planted in what it
// reads could carry the data out. To give the default agent another built-in,
// add its key here.
var defaultAgentBuiltins = []string{"exa"}

// toolsetLinks is what an agent may use: its attached connectors, or, for the
// default agent, the built-in connectors in defaultAgentBuiltins.
func (s *Service) toolsetLinks(ctx context.Context, id string, p auth.PrincipalRecord) ([]connectorLink, error) {
	if id == defaultAgentID {
		return s.builtinLinks(ctx, p)
	}
	a, err := agent.Require(ctx, s.db, id, p, false)
	if err != nil {
		return nil, err
	}
	return connectorLinks(ctx, s.db, a.ID)
}

// builtinLinks is what an agent holding the defaultAgentBuiltins, with all of
// their tools, would give p, limited to those the gateway offers. Like the
// connector list, it creates p's built-in rows on first use. If the gateway
// cannot say what it offers, p's existing rows for those keys stand: the gateway
// serves no tool it does not host.
func (s *Service) builtinLinks(ctx context.Context, p auth.PrincipalRecord) ([]connectorLink, error) {
	catalog, catalogErr := s.cfg.Connectors.Gateway.builtins(ctx, p.UserID)
	if catalogErr == nil {
		if err := s.ensureBuiltins(ctx, p, catalog); err != nil {
			return nil, err
		}
	}
	rows, err := s.db.MCPConnector.Query().
		Where(mcpconnector.OwnerUserIDEQ(p.UserID), mcpconnector.IsBuiltinEQ(true),
			mcpconnector.BuiltinKeyIn(defaultAgentBuiltins...)).
		Order(ent.Asc(mcpconnector.FieldSlug), ent.Asc(mcpconnector.FieldID)).All(ctx)
	if err != nil {
		return nil, err
	}
	links := make([]connectorLink, 0, len(rows))
	for _, row := range rows {
		if _, offered := catalog[common.Value(row.BuiltinKey)]; offered || catalogErr != nil {
			links = append(links, connectorLink{Connector: connectorFromRow(row), CreatedAt: row.CreatedAt})
		}
	}
	return links, nil
}

func (s *Service) toolset(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	links, err := s.toolsetLinks(ctx, r.PathValue("agent_id"), p)
	if err != nil {
		return err
	}
	result := struct {
		Version     string            `json:"config_version"`
		Connections []connection      `json:"connections"`
		Missing     []connectorPrompt `json:"missing"`
	}{Connections: []connection{}, Missing: []connectorPrompt{}}
	type revision struct {
		Connector  time.Time
		Credential time.Time
	}
	revisions := make([]revision, 0, len(links))
	for _, l := range links {
		c := l.Connector
		kind, address := common.Value(c.AuthType), common.Value(c.URL)
		prompt := connectorPrompt{ID: c.ID, Name: common.Value(c.Name), Slug: c.Slug, Auth: kind, ToolCount: len(c.Tools)}
		var schemas []toolInfo
		if c.market() {
			schemas = marketTools(l, p.UserID)
			if len(schemas) == 0 || s.cfg.Connectors.Market == nil {
				continue
			}
			if kind != "none" {
				cred, err := credentialFor(ctx, s.db, c.ID, p.UserID)
				if err != nil {
					return err
				}
				if !cred.Active {
					prompt.Reason = "Connect this app in the marketplace first."
					result.Missing = append(result.Missing, prompt)
					continue
				}
				revisions = append(revisions, revision{c.UpdatedAt, cred.Updated})
			}
			kind, address = "builtin", ""
		} else if c.Builtin {
			if common.Value(c.BuiltinKey) == "" {
				continue
			}
			if common.Value(c.BuiltinKey) == "sheets" {
				personal, allowed := s.sheetConnector(ctx, p, r.PathValue("agent_id"), c.ID, links)
				if !allowed {
					continue
				}
				status, err := s.cfg.Connectors.Sheets.forUser(p.UserID).account(ctx, personal, "status", "", "")
				if err != nil || status.Phase != "active" {
					prompt.Reason = "Connect Google Sheets first."
					result.Missing = append(result.Missing, prompt)
					continue
				}
			}
			kind, address = "builtin", ""
			revisions = append(revisions, revision{Connector: c.UpdatedAt})
		} else {
			url, err := s.cfg.Connectors.resolveTarget(ctx, address)
			if err != nil {
				prompt.Reason = "Its address is not permitted."
				result.Missing = append(result.Missing, prompt)
				continue
			}
			address = url.String()
			cred, err := credentialFor(ctx, s.db, c.ID, p.UserID)
			if err != nil {
				return err
			}
			revisions = append(revisions, revision{c.UpdatedAt, cred.Updated})
			if kind != "none" && (!cred.Active || (c.authStatus(cred) != "connected" && c.authStatus(cred) != "error")) {
				prompt.Reason = common.Value(cred.Error)
				if prompt.Reason == "" {
					prompt.Reason = "Not connected yet."
				}
				result.Missing = append(result.Missing, prompt)
				continue
			}
		}
		tools := l.Tools
		if len(tools) == 0 {
			tools = nil
		}
		result.Connections = append(result.Connections, connection{
			ID: c.ID, Slug: c.Slug, Name: common.Value(c.Name), URL: address, Transport: common.Value(c.Transport),
			Auth: kind, BuiltinKey: common.Value(c.BuiltinKey), Tools: tools, Schemas: schemas,
		})
	}
	if len(links) > 0 {
		data, err := json.Marshal([]any{result.Connections, result.Missing, revisions})
		if err != nil {
			return err
		}
		sum := sha256.Sum256(data)
		result.Version = hex.EncodeToString(sum[:])
	}
	if !strings.HasPrefix(r.URL.Path, "/internal/mcp-gateway/") {
		for i := range result.Connections {
			result.Connections[i].URL = ""
		}
	}
	httpapi.Respond(w, 200, result)
	return nil
}

type credentialHeader struct {
	Name   string `json:"header_name"`
	Value  string `json:"header_value"`
	secret string
}

func (s *Service) issueGatewayCredential(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		URL     string `json:"url"`
		Refresh bool   `json:"refresh"`
	}
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	if input.URL == "" {
		return httpapi.Invalid("Connector URL is required")
	}
	ctx := r.Context()
	a, err := agent.Require(ctx, s.db, r.PathValue("agent_id"), p, false)
	if err != nil {
		return err
	}
	scope := &credentialScope{agentID: a.ID, url: input.URL}
	grant, err := s.credentialGrant(ctx, r.PathValue("connector_id"), p, input.Refresh, scope)
	if err == nil {
		httpapi.Respond(w, http.StatusOK, grant)
	}
	return err
}
