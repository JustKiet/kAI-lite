package agent

import (
	"context"
	"net/http"
	"time"
	"unicode/utf8"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/catalog"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/agentconfig"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/access"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

type agentFields struct {
	Name         *string  `json:"name"`
	Description  *string  `json:"description"`
	SystemPrompt *string  `json:"system_prompt"`
	Temperature  *float64 `json:"temperature"`
	MaxTokens    *int32   `json:"max_tokens"`
	Effort       *string  `json:"reasoning_effort"`
	ModelName    *string  `json:"model_name"`
	BuiltinTools []string `json:"enabled_builtin_tools"`
}

type Record struct {
	access.Scope
	agentFields
	ID        string    `json:"id"`
	UserID    string    `json:"user_id"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func agentFromRow(row *ent.AgentConfig) Record {
	effort := row.ReasoningEffort
	if effort != nil && !catalog.ValidEffort(*effort) {
		effort = nil
	}
	return Record{
		Scope: access.Scope{Visibility: row.Visibility, OrganizationID: row.OrganizationID, GroupID: row.GroupID, Hidden: row.HiddenFromMembers},
		agentFields: agentFields{
			Name: &row.Name, Description: row.Description, SystemPrompt: row.SystemPrompt,
			Temperature: row.Temperature, MaxTokens: row.MaxTokens, Effort: effort,
			ModelName: &row.ModelName, BuiltinTools: row.EnabledBuiltinTools,
		},
		ID: row.ID, UserID: row.UserID, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

func requireAgent(ctx context.Context, db *ent.Client, id string, p auth.PrincipalRecord, write bool) (Record, error) {
	query := db.AgentConfig.Query().Where(agentconfig.IDEQ(id))
	if write {
		query.ForUpdate()
	}
	row, err := query.Only(ctx)
	if ent.IsNotFound(err) {
		return Record{}, httpapi.Missing("Agent")
	}
	if err != nil {
		return Record{}, err
	}
	a := agentFromRow(row)

	if err := access.Check("Agent", a.Scope, a.UserID, p, write); err != nil {
		return Record{}, err
	}

	return a, nil
}

func (s *Service) listAgents(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	rows, err := s.db.AgentConfig.Query().Where(access.VisibleResources(p, common.Wants(r, "manageable"))).
		Order(ent.Desc(agentconfig.FieldCreatedAt), ent.Asc(agentconfig.FieldID)).All(r.Context())
	if err != nil {
		return err
	}
	result := make([]Record, 0, len(rows))
	for _, row := range rows {
		result = append(result, agentFromRow(row))
	}
	httpapi.Respond(w, 200, result)
	return nil
}

func (s *Service) getAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	row, err := requireAgent(r.Context(), s.db, r.PathValue("agent_id"), p, false)
	if err == nil {
		httpapi.Respond(w, 200, row)
	}
	return err
}

func insertAgent(ctx context.Context, db *ent.Client, a Record) error {
	create := db.AgentConfig.Create().
		SetID(a.ID).SetUserID(a.UserID).SetName(*a.Name).SetModelName(*a.ModelName).
		SetNillableDescription(a.Description).SetNillableSystemPrompt(a.SystemPrompt).
		SetNillableTemperature(a.Temperature).SetNillableMaxTokens(a.MaxTokens).SetNillableReasoningEffort(a.Effort).
		SetVisibility(a.Visibility).SetNillableOrganizationID(a.OrganizationID).SetNillableGroupID(a.GroupID).
		SetHiddenFromMembers(a.Hidden).SetCreatedAt(a.CreatedAt).SetUpdatedAt(a.UpdatedAt)
	if a.BuiltinTools != nil {
		create.SetEnabledBuiltinTools(a.BuiltinTools)
	}
	return create.Exec(ctx)
}

func (s *Service) validateAgent(fields agentFields, model string) error {
	for _, field := range []*string{fields.Name, fields.ModelName} {
		if field != nil && (utf8.RuneCountInString(*field) > 255 || *field == "") {
			return httpapi.Invalid("Name and model_name must contain 1–255 characters")
		}
	}
	if fields.ModelName != nil {
		model = *fields.ModelName
	}
	return s.catalog.Validate(model, fields.ModelName != nil, fields.Effort)
}

func (s *Service) createAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		access.Scope
		agentFields
	}
	if err := httpapi.Decode(w, r, &input); err != nil {
		return err
	}
	if input.Name == nil || input.ModelName == nil {
		return httpapi.Invalid("name and model_name are required")
	}
	if err := s.validateAgent(input.agentFields, ""); err != nil {
		return err
	}
	scope, err := access.ResolveScope(input.Scope, p)
	if err != nil {
		return err
	}
	now := common.UTC()
	a := Record{Scope: scope, agentFields: input.agentFields, ID: common.UID(), UserID: p.UserID, CreatedAt: now, UpdatedAt: now}
	if err := insertAgent(r.Context(), s.db, a); err != nil {
		return err
	}
	httpapi.Respond(w, 201, a)
	return nil
}

func (s *Service) updateAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var update struct {
		agentFields
		Hidden *bool `json:"hidden_from_members"`
	}
	if err := httpapi.Decode(w, r, &update); err != nil {
		return err
	}
	ctx := r.Context()
	var a Record
	err := withTx(s, ctx, func(tx *ent.Client) error {
		var err error
		a, err = requireAgent(ctx, tx, r.PathValue("agent_id"), p, true)
		if err != nil {
			return err
		}
		if common.Value(update.Hidden) && a.Visibility == auth.Personal {
			return httpapi.Bad("Personal agents cannot be hidden")
		}
		if err := s.validateAgent(update.agentFields, common.Value(a.ModelName)); err != nil {
			return err
		}
		updateRow := tx.AgentConfig.UpdateOneID(a.ID).
			SetNillableName(update.Name).SetNillableDescription(update.Description).SetNillableSystemPrompt(update.SystemPrompt).
			SetNillableTemperature(update.Temperature).SetNillableMaxTokens(update.MaxTokens).SetNillableReasoningEffort(update.Effort).
			SetNillableModelName(update.ModelName).SetNillableHiddenFromMembers(update.Hidden).SetUpdatedAt(common.UTC())
		if update.BuiltinTools != nil {
			updateRow.SetEnabledBuiltinTools(update.BuiltinTools)
		}
		row, err := updateRow.Save(ctx)
		if err == nil {
			a = agentFromRow(row)
		}
		return err
	})
	if err == nil {
		httpapi.Respond(w, 200, a)
	}
	return err
}

func (s *Service) deleteAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	err := withTx(s, ctx, func(tx *ent.Client) error {
		a, err := requireAgent(ctx, tx, r.PathValue("agent_id"), p, true)
		if err != nil {
			return err
		}
		return tx.AgentConfig.DeleteOneID(a.ID).Exec(ctx)
	})
	if err == nil {
		httpapi.Respond(w, 204, nil)
	}
	return err
}

func (s *Service) duplicateAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	var clone Record
	err := withTx(s, ctx, func(tx *ent.Client) error {
		original, err := requireAgent(ctx, tx, r.PathValue("agent_id"), p, false)
		if err != nil {
			return err
		}
		clone = original
		clone.ID, clone.UserID = common.UID(), p.UserID
		clone.CreatedAt = common.UTC()
		clone.UpdatedAt = clone.CreatedAt
		clone.Scope = access.Scope{Visibility: auth.Personal}
		copyName := []rune(common.Value(original.Name))
		if len(copyName) > 248 {
			copyName = copyName[:248]
		}
		name := string(copyName) + " (copy)"
		clone.Name = &name
		if err := insertAgent(ctx, tx, clone); err != nil {
			return err
		}
		if s.connectorCopier == nil {
			return nil
		}
		return s.connectorCopier.CopyAgentConnectors(ctx, tx, original.ID, clone.ID, p)
	})
	if err == nil {
		httpapi.Respond(w, 201, clone)
	}
	return err
}
