package agent

import (
	"context"
	"net/http"
	"strings"
	"time"

	entsql "entgo.io/ent/dialect/sql"
	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/agentskill"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/blobdelete"
	skilldb "github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent/skill"
	"github.com/gin-gonic/gin"
)

type skill struct {
	Scope
	ID           string    `json:"id"`
	UserID       string    `json:"user_id"`
	Name         string    `json:"name"`
	DisplayName  string    `json:"display_name"`
	Description  string    `json:"description"`
	BlobPrefix   string    `json:"blob_prefix"`
	AllowedTools []string  `json:"allowed_tools"`
	SourceType   string    `json:"source_type"`
	SizeBytes    int64     `json:"size_bytes"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

func (s *Service) skillRoutes(router *gin.Engine) {
	register(router, http.MethodGet, "/skills", s.secure(s.listSkills))
	register(router, http.MethodPost, "/skills", s.secure(s.createSkill))
	register(router, http.MethodPost, "/skills/upload-url", s.secure(s.uploadURL))
	register(router, http.MethodPost, "/skills/confirm-upload", s.secure(s.confirmUpload))
	register(router, http.MethodGet, "/skills/:skill_id", s.secure(s.getSkill))
	register(router, http.MethodGet, "/skills/:skill_id/files", s.secure(s.skillFiles))
	register(router, http.MethodGet, "/skills/:skill_id/files/*path", s.secure(s.skillFileURL))
	register(router, http.MethodPatch, "/skills/:skill_id", s.secure(s.updateSkill))
	register(router, http.MethodDelete, "/skills/:skill_id", s.secure(s.deleteSkill))
	register(router, http.MethodGet, "/agents/:agent_id/skills", s.secure(s.agentSkills))
	register(router, http.MethodGet, "/agents/:agent_id/skills/bundle", s.secure(s.skillBundle))
	register(router, http.MethodPost, "/agents/:agent_id/skills/:skill_id", s.secure(s.enableSkill))
	register(router, http.MethodDelete, "/agents/:agent_id/skills/:skill_id", s.secure(s.disableSkill))
}

func skillFromRow(row *ent.Skill) skill {
	return skill{
		Scope: Scope{Visibility: row.Visibility, OrganizationID: row.OrganizationID, GroupID: row.GroupID, Hidden: row.HiddenFromMembers},
		ID:    row.ID, UserID: row.UserID, Name: row.Name, DisplayName: row.DisplayName, Description: row.Description,
		BlobPrefix: row.BlobPrefix, AllowedTools: row.AllowedTools, SourceType: row.SourceType, SizeBytes: row.SizeBytes,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

func requireSkill(ctx context.Context, db *ent.Client, id string, p auth.PrincipalRecord, write bool) (skill, error) {
	query := db.Skill.Query().Where(skilldb.IDEQ(id))
	if write {
		query.ForUpdate()
	}
	row, err := query.Only(ctx)
	if ent.IsNotFound(err) {
		return skill{}, missing("Skill")
	}
	if err != nil {
		return skill{}, err
	}
	item := skillFromRow(row)
	return item, access("Skill", item.Scope, item.UserID, p, write)
}

func uploadKey(user, id string) string { return "users/" + user + "/_skill_uploads/" + id + ".zip" }
func skillKey(user, id string) string  { return "users/" + user + "/skills/" + id + "/" }

func (s *Service) listSkills(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	rows, err := s.db.Skill.Query().Where(visibleResources(p, wants(r, "manageable"))).
		Order(ent.Desc(skilldb.FieldCreatedAt), ent.Asc(skilldb.FieldID)).All(r.Context())
	if err != nil {
		return err
	}
	items := make([]skill, 0, len(rows))
	for _, row := range rows {
		items = append(items, skillFromRow(row))
	}
	respond(w, 200, items)
	return nil
}

func (s *Service) createSkill(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		Scope
		Name         *string  `json:"name"`
		DisplayName  *string  `json:"display_name"`
		Description  *string  `json:"description"`
		Instructions *string  `json:"instructions"`
		AllowedTools []string `json:"allowed_tools"`
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	if input.Name == nil || input.DisplayName == nil || input.Description == nil || input.Instructions == nil {
		return invalid("name, display_name, description and instructions are required")
	}
	md := frontmatter{*input.Name, *input.Description, input.AllowedTools}
	if err := validateSkill(md.Name, *input.DisplayName, md.Description); err != nil {
		return err
	}
	scope, err := resolveScope(input.Scope, p)
	if err != nil {
		return err
	}
	content, err := renderSkill(md, *input.Instructions)
	if err != nil {
		return err
	}
	item := newSkill(uid(), p.UserID, md, *input.DisplayName, "form", scope)
	err = withTx(s, r.Context(), func(tx *ent.Client) error {
		return s.insertSkill(r.Context(), tx, &item, map[string][]byte{"SKILL.md": content})
	})
	if err == nil {
		respond(w, 201, item)
	}
	return err
}

func (s *Service) uploadURL(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	id := uid()
	key := uploadKey(p.UserID, id)
	url, err := s.cfg.Storage.signPut(r.Context(), key)
	if err != nil {
		return err
	}
	ctx := r.Context()
	if err := withTx(s, ctx, func(tx *ent.Client) error {
		if err := enqueueDelete(ctx, tx, key, false, utc().Add(time.Hour)); err != nil {
			return err
		}
		return tx.SkillUpload.Create().SetID(key).Exec(ctx)
	}); err != nil {
		return err
	}
	respond(w, 201, map[string]string{"upload_url": url, "upload_id": id})
	return nil
}

func (s *Service) confirmUpload(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		Scope
		UploadID    string  `json:"upload_id"`
		DisplayName *string `json:"display_name"`
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	if !uploadID.MatchString(input.UploadID) || input.DisplayName == nil {
		return invalid("A valid upload_id and display_name are required")
	}
	scope, err := resolveScope(input.Scope, p)
	if err != nil {
		return err
	}
	ctx := r.Context()
	key := uploadKey(p.UserID, input.UploadID)
	var item skill
	err = withTx(s, ctx, func(tx *ent.Client) error {
		// Cleanup and confirmation synchronize on the pending deletion row.
		_, err := tx.BlobDelete.Query().Where(blobdelete.IDEQ(key), blobdelete.DeleteAfterGT(utc())).ForUpdate().Only(ctx)
		if ent.IsNotFound(err) {
			return missing("Upload")
		}
		if err != nil {
			return err
		}
		upload, err := tx.SkillUpload.Get(ctx, key)
		if ent.IsNotFound(err) {
			return missing("Upload")
		}
		if err != nil {
			return err
		}
		existing, err := tx.Skill.Get(ctx, input.UploadID)
		switch {
		case err == nil && existing.UserID == p.UserID && existing.SourceType == "zip":
			item = skillFromRow(existing)
			return nil
		case err == nil:
			return missing("Upload")
		case !ent.IsNotFound(err):
			return err
		case upload.Confirmed:
			return missing("Upload")
		}
		data, err := s.cfg.Storage.get(ctx, key, s.cfg.UploadLimit)
		if objectMissing(err) {
			return missing("Upload")
		}
		if err != nil {
			return err
		}
		md, files, err := unpackSkill(data)
		if err != nil {
			return err
		}
		if err := validateSkill(md.Name, *input.DisplayName, md.Description); err != nil {
			return err
		}
		item = newSkill(input.UploadID, p.UserID, md, *input.DisplayName, "zip", scope)
		// A previous interrupted confirmation may have uploaded a partial package.
		if err := s.cfg.Storage.removePrefix(ctx, item.BlobPrefix); err != nil {
			return err
		}
		if err := s.insertSkill(ctx, tx, &item, files); err != nil {
			return err
		}
		return tx.SkillUpload.UpdateOneID(key).SetConfirmed(true).Exec(ctx)
	})
	if err == nil {
		respond(w, 201, item)
	}
	return err
}

func newSkill(id, user string, md frontmatter, display, source string, scope Scope) skill {
	now := utc()
	return skill{Scope: scope, ID: id, UserID: user, Name: md.Name, DisplayName: display, Description: md.Description,
		BlobPrefix: skillKey(user, id), AllowedTools: md.AllowedTools, SourceType: source, CreatedAt: now, UpdatedAt: now}
}

func (s *Service) insertSkill(ctx context.Context, tx *ent.Client, item *skill, files map[string][]byte) error {
	for _, body := range files {
		item.SizeBytes += int64(len(body))
	}
	create := tx.Skill.Create().
		SetID(item.ID).SetUserID(item.UserID).SetName(item.Name).SetDisplayName(item.DisplayName).SetDescription(item.Description).
		SetBlobPrefix(item.BlobPrefix).SetSourceType(item.SourceType).SetSizeBytes(item.SizeBytes).
		SetVisibility(item.Visibility).SetNillableOrganizationID(item.OrganizationID).SetNillableGroupID(item.GroupID).
		SetHiddenFromMembers(item.Hidden).SetCreatedAt(item.CreatedAt).SetUpdatedAt(item.UpdatedAt)
	if item.AllowedTools != nil {
		create.SetAllowedTools(item.AllowedTools)
	}
	// Reserve the name before writing any object. Failed puts roll back the row.
	if err := create.Exec(ctx); err != nil {
		if isDuplicate(err) {
			return bad("You already have a skill with that name")
		}
		return err
	}
	for name, body := range files {
		if err := s.cfg.Storage.put(ctx, item.BlobPrefix+name, contentType(name), body); err != nil {
			s.cleanupFailedPrefix(ctx, item.BlobPrefix)
			return err
		}
	}
	return nil
}

func (s *Service) cleanupFailedPrefix(ctx context.Context, key string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if err := s.cfg.Storage.removePrefix(ctx, key); err != nil {
		s.log.Warn("Could not clean up incomplete skill objects")
	}
}

func (s *Service) getSkill(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	item, err := requireSkill(ctx, s.db, r.PathValue("skill_id"), p, false)
	if err != nil {
		return err
	}
	md, err := s.cfg.Storage.get(ctx, item.BlobPrefix+"SKILL.md", maxSingleFile)
	if err != nil {
		return err
	}
	respond(w, 200, struct {
		skill
		Markdown string `json:"skill_md"`
	}{item, string(md)})
	return nil
}

func (s *Service) skillFiles(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	item, err := requireSkill(ctx, s.db, r.PathValue("skill_id"), p, false)
	if err != nil {
		return err
	}
	objects, err := s.cfg.Storage.list(ctx, item.BlobPrefix)
	if err != nil {
		return err
	}
	type file struct {
		Path         string     `json:"path"`
		Size         int64      `json:"size"`
		LastModified *time.Time `json:"last_modified"`
	}
	files := make([]file, 0, len(objects))
	for _, o := range objects {
		if rel := strings.TrimPrefix(o.Key, item.BlobPrefix); safePath(rel) {
			files = append(files, file{rel, o.Size, o.LastModified})
		}
	}
	respond(w, 200, files)
	return nil
}

func (s *Service) skillFileURL(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	item, err := requireSkill(ctx, s.db, r.PathValue("skill_id"), p, false)
	if err != nil {
		return err
	}
	name := r.PathValue("path")
	if !safePath(name) {
		return invalid("Unsafe skill file path")
	}
	key := item.BlobPrefix + name
	exists, err := s.cfg.Storage.exists(ctx, key)
	if err != nil {
		return err
	}
	if !exists {
		return missing("Skill file")
	}
	url, err := s.cfg.Storage.signGet(ctx, key, false)
	if err == nil {
		respond(w, 200, map[string]string{"url": url})
	}
	return err
}

func (s *Service) updateSkill(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	var input struct {
		DisplayName  *string  `json:"display_name"`
		Description  *string  `json:"description"`
		Instructions *string  `json:"instructions"`
		AllowedTools []string `json:"allowed_tools"`
		Hidden       *bool    `json:"hidden_from_members"`
	}
	if err := decode(w, r, &input); err != nil {
		return err
	}
	ctx := r.Context()
	var item skill
	err := withTx(s, ctx, func(tx *ent.Client) error {
		var err error
		item, err = requireSkill(ctx, tx, r.PathValue("skill_id"), p, true)
		if err != nil {
			return err
		}
		if value(input.Hidden) && item.Visibility == auth.Personal {
			return bad("Personal skills cannot be hidden")
		}
		if input.DisplayName != nil {
			item.DisplayName = *input.DisplayName
		}
		if input.Description != nil {
			item.Description = *input.Description
		}
		if input.AllowedTools != nil {
			item.AllowedTools = input.AllowedTools
		}
		if input.Hidden != nil {
			item.Hidden = *input.Hidden
		}
		if err := validateSkill(item.Name, item.DisplayName, item.Description); err != nil {
			return err
		}
		if input.Instructions != nil {
			md, err := renderSkill(frontmatter{item.Name, item.Description, item.AllowedTools}, *input.Instructions)
			if err != nil {
				return err
			}
			old := item.BlobPrefix
			item.BlobPrefix = skillKey(item.UserID, item.ID+"-"+uid())
			item.SizeBytes, err = s.writeSkillRevision(ctx, old, item.BlobPrefix, md)
			if err != nil {
				s.cleanupFailedPrefix(ctx, item.BlobPrefix)
				return err
			}
			if err := enqueueDelete(ctx, tx, old, true, utc().Add(time.Hour)); err != nil {
				s.cleanupFailedPrefix(ctx, item.BlobPrefix)
				return err
			}
		}
		item.UpdatedAt = utc()
		update := tx.Skill.UpdateOneID(item.ID).
			SetDisplayName(item.DisplayName).SetDescription(item.Description).SetHiddenFromMembers(item.Hidden).
			SetUpdatedAt(item.UpdatedAt).SetBlobPrefix(item.BlobPrefix).SetSizeBytes(item.SizeBytes)
		if item.AllowedTools != nil {
			update.SetAllowedTools(item.AllowedTools)
		}
		return update.Exec(ctx)
	})
	if err == nil {
		respond(w, 200, item)
	}
	return err
}

func (s *Service) writeSkillRevision(ctx context.Context, old, next string, md []byte) (int64, error) {
	objects, err := s.cfg.Storage.list(ctx, old)
	if err != nil {
		return 0, err
	}
	total := int64(len(md))
	for _, o := range objects {
		rel := strings.TrimPrefix(o.Key, old)
		if rel == "SKILL.md" || !safePath(rel) {
			continue
		}
		data, err := s.cfg.Storage.get(ctx, o.Key, maxSingleFile)
		if err != nil {
			return 0, err
		}
		total += int64(len(data))
		if total > maxSkillBytes {
			return 0, invalid("Updated skill exceeds the size limit")
		}
		if err := s.cfg.Storage.put(ctx, next+rel, contentType(rel), data); err != nil {
			return 0, err
		}
	}
	return total, s.cfg.Storage.put(ctx, next+"SKILL.md", "text/markdown", md)
}

func (s *Service) deleteSkill(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	err := withTx(s, ctx, func(tx *ent.Client) error {
		item, err := requireSkill(ctx, tx, r.PathValue("skill_id"), p, true)
		if err != nil {
			return err
		}
		if err := tx.Skill.DeleteOneID(item.ID).Exec(ctx); err != nil {
			return err
		}
		return enqueueDelete(ctx, tx, item.BlobPrefix, true, utc())
	})
	if err == nil {
		respond(w, 204, nil)
	}
	return err
}

func enqueueDelete(ctx context.Context, db *ent.Client, key string, prefix bool, after time.Time) error {
	return db.BlobDelete.Create().SetID(key).SetIsPrefix(prefix).SetDeleteAfter(after).
		OnConflict(
			entsql.ConflictColumns(blobdelete.FieldID),
			entsql.ResolveWith(func(u *entsql.UpdateSet) {
				u.Set(blobdelete.FieldDeleteAfter, entsql.Expr("LEAST(agent_blob_deletes.delete_after, excluded.delete_after)"))
			}),
		).Exec(ctx)
}

func (s *Service) RunBlobCleanup(ctx context.Context) {
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		for range 32 {
			var deleted bool
			op, cancel := context.WithTimeout(ctx, 15*time.Second)
			err := withTx(s, op, func(tx *ent.Client) error {
				job, err := tx.BlobDelete.Query().Where(blobdelete.DeleteAfterLTE(utc())).
					Order(ent.Asc(blobdelete.FieldDeleteAfter)).
					ForUpdate(entsql.WithLockAction(entsql.SkipLocked)).First(op)
				if ent.IsNotFound(err) {
					return nil
				}
				if err != nil {
					return err
				}
				if job.IsPrefix {
					err = s.cfg.Storage.removePrefix(op, job.ID)
				} else {
					err = s.cfg.Storage.remove(op, job.ID)
				}
				if err != nil {
					return tx.BlobDelete.UpdateOneID(job.ID).SetDeleteAfter(utc().Add(time.Minute)).Exec(op)
				}
				deleted = true
				return tx.BlobDelete.DeleteOneID(job.ID).Exec(op)
			})
			cancel()
			if err != nil || !deleted {
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (s *Service) linkedSkills(r *http.Request, p auth.PrincipalRecord) ([]skill, error) {
	ctx := r.Context()
	a, err := requireAgent(ctx, s.db, r.PathValue("agent_id"), p, false)
	if err != nil {
		return nil, err
	}
	// An attachment shares the skill with users who can run the agent.
	links, err := s.db.AgentSkill.Query().Where(agentskill.AgentConfigIDEQ(a.ID)).
		Order(ent.Asc(agentskill.FieldEnabledAt), ent.Asc(agentskill.FieldSkillID)).WithSkill().All(ctx)
	if err != nil {
		return nil, err
	}
	items := make([]skill, 0, len(links))
	for _, link := range links {
		if row := link.Edges.Skill; row != nil {
			items = append(items, skillFromRow(row))
		}
	}
	return items, nil
}

func (s *Service) agentSkills(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	items, err := s.linkedSkills(r, p)
	if err == nil {
		respond(w, 200, items)
	}
	return err
}

func (s *Service) skillBundle(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	items, err := s.linkedSkills(r, p)
	if err != nil {
		return err
	}
	service, err := s.cfg.Auth.Service(r)
	useWorkerEndpoint := err == nil && service.UserID != nil && r.Header.Get("Authorization") == ""
	ctx := r.Context()
	result := make([]map[string]any, 0, len(items))
	for _, item := range items {
		objects, err := s.cfg.Storage.list(ctx, item.BlobPrefix)
		if err != nil {
			return err
		}
		files := make([]map[string]string, 0, len(objects))
		for _, o := range objects {
			rel := strings.TrimPrefix(o.Key, item.BlobPrefix)
			if !safePath(rel) {
				continue
			}
			url, err := s.cfg.Storage.signGet(ctx, o.Key, useWorkerEndpoint)
			if err != nil {
				return err
			}
			files = append(files, map[string]string{"rel_path": rel, "url": url})
		}
		result = append(result, map[string]any{"name": item.Name, "display_name": item.DisplayName, "updated_at": item.UpdatedAt, "files": files})
	}
	respond(w, 200, result)
	return nil
}

func (s *Service) enableSkill(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	err := withTx(s, ctx, func(tx *ent.Client) error {
		a, err := requireAgent(ctx, tx, r.PathValue("agent_id"), p, true)
		if err != nil {
			return err
		}
		item, err := requireSkill(ctx, tx, r.PathValue("skill_id"), p, false)
		if err != nil {
			return err
		}
		return tx.AgentSkill.Create().SetAgentConfigID(a.ID).SetSkillID(item.ID).SetEnabledAt(utc()).
			OnConflict(entsql.ConflictColumns(agentskill.FieldAgentConfigID, agentskill.FieldSkillID), entsql.DoNothing()).Exec(ctx)
	})
	if err == nil {
		respond(w, 201, map[string]string{"status": "enabled"})
	}
	return err
}

func (s *Service) disableSkill(w http.ResponseWriter, r *http.Request, p auth.PrincipalRecord) error {
	ctx := r.Context()
	err := withTx(s, ctx, func(tx *ent.Client) error {
		a, err := requireAgent(ctx, tx, r.PathValue("agent_id"), p, true)
		if err != nil {
			return err
		}
		_, err = tx.AgentSkill.Delete().Where(agentskill.AgentConfigIDEQ(a.ID), agentskill.SkillIDEQ(r.PathValue("skill_id"))).Exec(ctx)
		return err
	})
	if err == nil {
		respond(w, 204, nil)
	}
	return err
}
