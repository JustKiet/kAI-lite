package mcpconnector

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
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
		if !auth.CanSee(c.Scope.Resource(c.OwnerID), p) || (c.Builtin && s.builtinURL(c) == "") {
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
	ID        string   `json:"connector_id"`
	Slug      string   `json:"slug"`
	Name      string   `json:"name"`
	URL       string   `json:"url"`
	Transport string   `json:"transport"`
	Auth      string   `json:"auth"`
	Tools     []string `json:"enabled_tools"`
}
type connectorPrompt struct {
	ID        string `json:"connector_id"`
	Name      string `json:"name"`
	Slug      string `json:"slug"`
	Auth      string `json:"auth_type"`
	Reason    string `json:"reason"`
	ToolCount int    `json:"tool_count"`
}

func (s *Service) toolset(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	a, err := agent.Require(ctx, s.db, r.PathValue("agent_id"), p, false)
	if err != nil {
		return err
	}
	links, err := connectorLinks(ctx, s.db, a.ID)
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
		if c.Builtin {
			address = s.builtinURL(c)
			if address == "" {
				continue
			}
			kind = "builtin"
			revisions = append(revisions, revision{Connector: c.UpdatedAt})
		} else {
			url, err := s.cfg.Connectors.policy.check(ctx, address)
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
		result.Connections = append(result.Connections, connection{c.ID, c.Slug, common.Value(c.Name), address, common.Value(c.Transport), kind, tools})
	}
	if len(links) > 0 {
		data, err := json.Marshal([]any{result.Connections, result.Missing, revisions})
		if err != nil {
			return err
		}
		sum := sha256.Sum256(data)
		result.Version = hex.EncodeToString(sum[:])
	}
	httpapi.Respond(w, 200, result)
	return nil
}

type credentialHeader struct {
	Name   string `json:"header_name"`
	Value  string `json:"header_value"`
	secret string
}

func (s *Service) issueCredential(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	grant, err := s.credentialGrant(r.Context(), r.PathValue("connector_id"), p, common.Wants(r, "refresh"))
	if err == nil {
		httpapi.Respond(w, 200, grant)
	}
	return err
}
