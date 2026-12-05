package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/ent"
	"github.com/gin-gonic/gin"
)

type conversationView struct {
	ID        string                     `json:"id"`
	Title     string                     `json:"title"`
	UserID    string                     `json:"user_id"`
	ProjectID *string                    `json:"project_id"`
	SandboxID *string                    `json:"sandbox_id"`
	Metadata  map[string]json.RawMessage `json:"metadata"`
	Messages  []map[string]any           `json:"messages"`
	CreatedAt time.Time                  `json:"created_at"`
	UpdatedAt time.Time                  `json:"updated_at"`
	ActiveRun *data.ActiveRun            `json:"active_run"`
}

func conversationResponse(thread *ent.Conversation) conversationView {
	var title string
	if thread.Title != nil {
		title = *thread.Title
	}
	return conversationView{
		ID: thread.ID, UserID: thread.UserID, Title: title, ProjectID: thread.ProjectID,
		SandboxID: thread.SandboxID, Metadata: thread.MetadataJSON, Messages: []map[string]any{},
		CreatedAt: thread.CreatedAt, UpdatedAt: thread.UpdatedAt,
	}
}

func (a *Application) listConversations(c *gin.Context) {
	ctx, userID := c.Request.Context(), principal(c).UserID
	var projectID *string
	if id, found := c.GetQuery("project_id"); found {
		projectID = &id
	}
	threads, err := a.store.ListConversations(ctx, userID, projectID)
	if err != nil {
		a.fail(c, err)
		return
	}
	runs, err := a.store.ActiveRuns(ctx, userID, a.config.ActiveRunWindow)
	if err != nil {
		a.fail(c, err)
		return
	}
	output := make([]conversationView, 0, len(threads))
	for _, thread := range threads {
		view := conversationResponse(thread)
		if run, exists := runs[thread.ID]; exists {
			view.ActiveRun = &run
		}
		output = append(output, view)
	}
	c.JSON(http.StatusOK, output)
}

func (a *Application) createConversation(c *gin.Context) {
	var body struct {
		Title     *string                    `json:"title"`
		ProjectID *string                    `json:"project_id"`
		Metadata  map[string]json.RawMessage `json:"metadata"`
	}
	if !decode(c, &body) {
		return
	}
	if body.Title == nil || utf8.RuneCountInString(*body.Title) > 255 {
		invalid(c, "title", "A title of at most 255 characters is required")
		return
	}
	thread, err := a.store.CreateConversation(c.Request.Context(), principal(c).UserID, *body.Title, body.ProjectID, body.Metadata)
	if err != nil {
		a.fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, conversationResponse(thread))
}

func (a *Application) getConversation(c *gin.Context) {
	ctx, id, userID := c.Request.Context(), c.Param("id"), principal(c).UserID
	thread, err := a.store.Conversation(ctx, id, userID)
	if err != nil {
		a.fail(c, err)
		return
	}
	messages, err := a.richMessages(ctx, id, userID, false)
	if err != nil {
		a.fail(c, err)
		return
	}
	runs, err := a.store.ActiveRuns(ctx, userID, a.config.ActiveRunWindow)
	if err != nil {
		a.fail(c, err)
		return
	}
	output := conversationResponse(thread)
	output.Messages = messages
	if run, exists := runs[id]; exists {
		output.ActiveRun = &run
	}
	c.JSON(http.StatusOK, output)
}

func (a *Application) updateConversation(c *gin.Context) {
	var body struct {
		Title     *string                    `json:"title"`
		ProjectID json.RawMessage            `json:"project_id"`
		Metadata  map[string]json.RawMessage `json:"metadata"`
	}
	if !decode(c, &body) {
		return
	}
	if body.Title != nil && utf8.RuneCountInString(*body.Title) > 255 {
		invalid(c, "title", "Title must have at most 255 characters")
		return
	}
	patch := data.ConversationPatch{Title: body.Title, Metadata: body.Metadata, SetProject: body.ProjectID != nil}
	if patch.SetProject && json.Unmarshal(body.ProjectID, &patch.ProjectID) != nil {
		invalid(c, "project_id", "Expected a project ID or null")
		return
	}
	thread, err := a.store.UpdateConversation(c.Request.Context(), c.Param("id"), principal(c).UserID, patch)
	if err != nil {
		a.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, conversationResponse(thread))
}

func (a *Application) deleteConversation(c *gin.Context) {
	ctx, id, userID := c.Request.Context(), c.Param("id"), principal(c).UserID
	sandboxID, err := a.store.DeleteConversation(ctx, id, userID)
	if err != nil {
		a.fail(c, err)
		return
	}
	ctx = context.WithoutCancel(ctx)
	a.cleanupDocuments(ctx, "CONVERSATION", id, userID)
	if sandboxID != nil && *sandboxID != "" && a.config.Sandboxes != nil {
		if err := a.config.Sandboxes.DeleteSandbox(ctx, id, *sandboxID, userID); err != nil {
			a.logger.Warn("could not request sandbox cleanup", "conversation_id", id, "error", err)
		}
	}
	c.Status(http.StatusNoContent)
}

type projectView struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	UserID    string    `json:"user_id"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func projectResponse(project *ent.ProjectFolder) projectView {
	return projectView{project.ID, project.Name, project.UserID, project.CreatedAt, project.UpdatedAt}
}

func (a *Application) listProjects(c *gin.Context) {
	projects, err := a.store.ListProjects(c.Request.Context(), principal(c).UserID)
	if err != nil {
		a.fail(c, err)
		return
	}
	output := make([]projectView, 0, len(projects))
	for _, project := range projects {
		output = append(output, projectResponse(project))
	}
	c.JSON(http.StatusOK, output)
}

func (a *Application) createProject(c *gin.Context) {
	var body struct {
		Name *string `json:"name"`
	}
	if !decode(c, &body) {
		return
	}
	if body.Name == nil || utf8.RuneCountInString(*body.Name) > 255 {
		invalid(c, "name", "A name of at most 255 characters is required")
		return
	}
	project, err := a.store.CreateProject(c.Request.Context(), principal(c).UserID, *body.Name)
	if err != nil {
		a.fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, projectResponse(project))
}

func (a *Application) getProject(c *gin.Context) {
	project, err := a.store.Project(c.Request.Context(), c.Param("id"), principal(c).UserID)
	if err != nil {
		a.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, projectResponse(project))
}

func (a *Application) updateProject(c *gin.Context) {
	var body struct {
		Name *string `json:"name"`
	}
	if !decode(c, &body) {
		return
	}
	if body.Name != nil && utf8.RuneCountInString(*body.Name) > 255 {
		invalid(c, "name", "Name must have at most 255 characters")
		return
	}
	project, err := a.store.UpdateProject(c.Request.Context(), c.Param("id"), principal(c).UserID, body.Name)
	if err != nil {
		a.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, projectResponse(project))
}

func (a *Application) deleteProject(c *gin.Context) {
	ctx, id, userID := c.Request.Context(), c.Param("id"), principal(c).UserID
	if err := a.store.DeleteProject(ctx, id, userID); err != nil {
		a.fail(c, err)
		return
	}
	a.cleanupDocuments(context.WithoutCancel(ctx), "PROJECT", id, userID)
	c.Status(http.StatusNoContent)
}

func (a *Application) cleanupDocuments(ctx context.Context, scope, id, userID string) {
	if a.config.Documents != nil {
		if err := a.config.Documents.DeleteScope(ctx, scope, id, userID); err != nil {
			a.logger.Warn("could not clean up scoped documents", "scope", scope, "scope_id", id, "error", err)
		}
	}
}

func (a *Application) scopeAccess(c *gin.Context) {
	ctx, id, userID := c.Request.Context(), c.Param("id"), principal(c).UserID
	var err error
	switch strings.ToUpper(c.Param("scope_type")) {
	case "CONVERSATION":
		_, err = a.store.Conversation(ctx, id, userID)
	case "PROJECT":
		_, err = a.store.Project(ctx, id, userID)
	default:
		err = data.ErrNotFound
	}
	a.respond(c, http.StatusNoContent, nil, err)
}

type sandboxBinding struct {
	SandboxID *string `json:"sandbox_id"`
}

func (a *Application) getSandbox(c *gin.Context) {
	thread, err := a.store.Conversation(c.Request.Context(), c.Param("id"), principal(c).UserID)
	if err != nil {
		a.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, sandboxBinding{SandboxID: thread.SandboxID})
}

func (a *Application) setSandbox(c *gin.Context) {
	var body sandboxBinding
	if !decode(c, &body) {
		return
	}
	if body.SandboxID != nil && utf8.RuneCountInString(*body.SandboxID) > 255 {
		invalid(c, "sandbox_id", "Sandbox ID must have at most 255 characters")
		return
	}
	err := a.store.BindSandbox(c.Request.Context(), c.Param("id"), principal(c).UserID, body.SandboxID)
	a.respond(c, http.StatusOK, body, err)
}
