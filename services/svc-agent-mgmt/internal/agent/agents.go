package agent

import (
	"context"
	"net/http"
	"time"
	"unicode/utf8"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/agentconfig"
	"github.com/gin-gonic/gin"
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

type agentRecord struct {
	Scope
	agentFields
	ID        string    `json:"id"`
	UserID    string    `json:"user_id"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func agentFromRow(row *ent.AgentConfig) agentRecord {
	effort := row.ReasoningEffort
	if effort != nil && !validEffort(*effort) {
		effort = nil
	}
	return agentRecord{
		Scope: Scope{Visibility: row.Visibility, OrganizationID: row.OrganizationID, GroupID: row.GroupID, Hidden: row.HiddenFromMembers},
		agentFields: agentFields{
			Name: &row.Name, Description: row.Description, SystemPrompt: row.SystemPrompt,
			Temperature: row.Temperature, MaxTokens: row.MaxTokens, Effort: effort,
			ModelName: &row.ModelName, BuiltinTools: row.EnabledBuiltinTools,
		},
		ID: row.ID, UserID: row.UserID, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

func (s *Service) agentRoutes(router *gin.Engine) {
	register(router, http.MethodGet, "/agents", s.secure(s.listAgents))
	register(router, http.MethodPost, "/agents", s.secure(s.createAgent))
	register(router, http.MethodGet, "/agents/:agent_id", s.secure(s.getAgent))
	register(router, http.MethodPatch, "/agents/:agent_id", s.secure(s.updateAgent))
	register(router, http.MethodDelete, "/agents/:agent_id", s.secure(s.deleteAgent))
	register(router, http.MethodPost, "/agents/:agent_id/duplicate", s.secure(s.duplicateAgent))
}

func requireAgent(ctx context.Context, db *ent.Client, id string, p auth.PrincipalRecord, write bool) (agentRecord, error) {
	query := db.AgentConfig.Query().Where(agentconfig.IDEQ(id))
	if write {
		query.ForUpdate()
	}
	row, err := query.Only(ctx)
	if ent.IsNotFound(err) {
		return agentRecord{}, missing("Agent")
	}
	if err != nil {
		return agentRecord{}, err
	}
	a := agentFromRow(row)
	return a, access("Agent", a.Scope, a.UserID, p, write)
}

func (s *Service) listAgents(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	rows, err := s.db.AgentConfig.Query().Where(visibleResources(p, wants(r, "manageable"))).
		Order(ent.Desc(agentconfig.FieldCreatedAt), ent.Asc(agentconfig.FieldID)).All(r.Context())
	if err != nil {
		return err
	}
	result := make([]agentRecord, 0, len(rows))
	for _, row := range rows {
		result = append(result, agentFromRow(row))
	}
	respond(w, 200, result)
	return nil
}

func (s *Service) getAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	row, err := requireAgent(r.Context(), s.db, r.PathValue("agent_id"), p, false)
	if err == nil {
		respond(w, 200, row)
	}
	return err
}

func insertAgent(ctx context.Context, db *ent.Client, a agentRecord) error {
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
			return invalid("Name and model_name must contain 1–255 characters")
		}
	}
	if fields.ModelName != nil {
		model = *fields.ModelName
	}
	return s.cfg.Catalog.validate(model, fields.ModelName != nil, fields.Effort)
}

func (s *Service) createAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		Scope
		agentFields
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	if input.Name == nil || input.ModelName == nil {
		return invalid("name and model_name are required")
	}
	if err := s.validateAgent(input.agentFields, ""); err != nil {
		return err
	}
	scope, err := resolveScope(input.Scope, p)
	if err != nil {
		return err
	}
	now := utc()
	a := agentRecord{Scope: scope, agentFields: input.agentFields, ID: uid(), UserID: p.UserID, CreatedAt: now, UpdatedAt: now}
	if err := insertAgent(r.Context(), s.db, a); err != nil {
		return err
	}
	respond(w, 201, a)
	return nil
}

func (s *Service) updateAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var update struct {
		agentFields
		Hidden *bool `json:"hidden_from_members"`
	}
	if err := decode(w, r, &update); err != nil {
		return err
	}
	ctx := r.Context()
	var a agentRecord
	err := withTx(s, ctx, func(tx *ent.Client) error {
		var err error
		a, err = requireAgent(ctx, tx, r.PathValue("agent_id"), p, true)
		if err != nil {
			return err
		}
		if value(update.Hidden) && a.Visibility == auth.Personal {
			return bad("Personal agents cannot be hidden")
		}
		if err := s.validateAgent(update.agentFields, value(a.ModelName)); err != nil {
			return err
		}
		updateRow := tx.AgentConfig.UpdateOneID(a.ID).
			SetNillableName(update.Name).SetNillableDescription(update.Description).SetNillableSystemPrompt(update.SystemPrompt).
			SetNillableTemperature(update.Temperature).SetNillableMaxTokens(update.MaxTokens).SetNillableReasoningEffort(update.Effort).
			SetNillableModelName(update.ModelName).SetNillableHiddenFromMembers(update.Hidden).SetUpdatedAt(utc())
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
		respond(w, 200, a)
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
		respond(w, 204, nil)
	}
	return err
}

func (s *Service) duplicateAgent(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	var clone agentRecord
	err := withTx(s, ctx, func(tx *ent.Client) error {
		original, err := requireAgent(ctx, tx, r.PathValue("agent_id"), p, false)
		if err != nil {
			return err
		}
		clone = original
		clone.ID, clone.UserID = uid(), p.UserID
		clone.CreatedAt = utc()
		clone.UpdatedAt = clone.CreatedAt
		clone.Scope = Scope{Visibility: auth.Personal}
		copyName := []rune(value(original.Name))
		if len(copyName) > 248 {
			copyName = copyName[:248]
		}
		name := string(copyName) + " (copy)"
		clone.Name = &name
		if err := insertAgent(ctx, tx, clone); err != nil {
			return err
		}
		return s.copyConnectors(ctx, tx, original.ID, clone.ID, p)
	})
	if err == nil {
		respond(w, 201, clone)
	}
	return err
}
