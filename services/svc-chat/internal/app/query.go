package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func (a *Application) query(c *gin.Context) {
	req := decodeQuery(c)
	if req == nil {
		return
	}
	ctx := c.Request.Context()
	user := c.GetString("user_id")
	if agent := value(req.AgentID); agent != "" {
		allowed, err := a.Platform.CheckAgent(ctx, user, agent)
		if err != nil {
			a.unavailable(c, "Agent service unavailable", err)
			return
		}
		if !allowed {
			detail(c, http.StatusForbidden, "Agent not available to you")
			return
		}
	}
	if reasons := a.Models.Moderate(ctx, req.Content); len(reasons) != 0 {
		detail(c, http.StatusBadRequest, gin.H{
			"code": "CONTENT_BLOCKED", "message": "This message was blocked by the content policy.", "reasons": reasons,
		})
		return
	}
	docIDs := make([]string, 0, len(req.MentionedDocuments))
	for _, doc := range req.MentionedDocuments {
		docIDs = append(docIDs, *doc.DocumentID)
	}
	if len(docIDs) != 0 {
		pending, err := a.Platform.PendingDocuments(ctx, user, docIDs)
		if err != nil {
			a.Logger.Warn("could not check document readiness", "error", err)
		} else if len(pending) != 0 {
			detail(c, http.StatusConflict, gin.H{
				"code": "DOCUMENTS_NOT_READY", "documents": pending,
				"message": "Still processing: " + strings.Join(pending, ", ") + ". Try again once it has finished.",
			})
			return
		}
	}
	title := ""
	if value(req.ConversationID) == "" {
		title = a.createTitle(ctx, req.Content)
	}
	if ctx.Err() != nil {
		return
	}

	// Once accepted, persist and dispatch even if the SSE client disconnects.
	acceptCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 35*time.Second)
	defer cancel()
	sender, err := a.Prepare(acceptCtx)
	if err != nil {
		a.unavailable(c, "Worker queue unavailable", err)
		return
	}
	closeSender := sync.OnceFunc(sender.Close)
	defer closeSender()

	run := uuid.New()
	job := Job{
		RunID: run.String(), UserID: user, ConversationID: value(req.ConversationID),
		AgentID: req.AgentID, MentionedDocuments: req.MentionedDocuments, PageContext: req.PageContext,
	}
	if job.MentionedDocuments == nil {
		job.MentionedDocuments = []DocumentMention{}
	}
	if value(job.AgentID) == "" {
		job.AgentID = nil
	}
	if err := a.Runs.Record(acceptCtx, run, user, time.Now().Add(a.OwnerTTL)); err != nil {
		a.unavailable(c, "Run ownership unavailable", err)
		return
	}
	if job.ConversationID == "" {
		job.ConversationID, err = a.Platform.CreateConversation(acceptCtx, user, title, value(req.ProjectID))
		if err != nil {
			a.conversationError(c, err)
			return
		}
	}
	job.TurnSeq, err = a.Platform.SaveTurn(acceptCtx, job, req.Content, docIDs)
	if err != nil {
		a.conversationError(c, err)
		return
	}
	if value(req.ConversationID) != "" && req.TitleFromMessage {
		go a.retitle(context.WithoutCancel(ctx), job.ConversationID, user, req.Content)
	}

	raw, err := json.Marshal(job)
	if err == nil {
		err = sender.Publish(acceptCtx, raw)
	}
	var failure string
	if err != nil {
		a.Logger.Error("worker publish failed", "run_id", job.RunID, "error", err)
		if errors.Is(err, ErrRejected) {
			failure = a.recordRejection(sender, job)
		}
		// A lost confirmation leaves delivery indeterminate. The legacy worker
		// can process a run twice, so do not publish the same job again.
	}
	closeSender()
	cancel()

	if ctx.Err() != nil {
		return
	}
	openStream(c)
	start, _ := json.Marshal(gin.H{
		"type": "START", "content": "", "run_id": job.RunID,
		"conversation_id": job.ConversationID, "turn_seq": job.TurnSeq,
	})
	if !writeFrame(c, "", string(start)) {
		return
	}
	if failure != "" {
		if writeFrame(c, "", failure) {
			writeFrame(c, "", "[DONE]")
		}
		return
	}
	a.relay(c, job.RunID, "0")
}

func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func (a *Application) createTitle(ctx context.Context, content string) string {
	title, err := a.Models.Title(ctx, content)
	if err == nil && title != "" {
		return title
	}
	prefix := []rune(strings.TrimSpace(content))
	if len(prefix) == 0 {
		return "New conversation"
	}
	return string(prefix[:min(60, len(prefix))])
}

func (a *Application) retitle(parent context.Context, conversation, user, content string) {
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	title, err := a.Models.Title(ctx, content)
	if err == nil && title != "" {
		err = a.Platform.RenameConversation(ctx, user, conversation, title)
	}
	if err != nil {
		a.Logger.Warn("could not retitle conversation", "conversation_id", conversation, "error", err)
	}
}

func (a *Application) recordRejection(sender Dispatch, job Job) string {
	const failure = `{"type":"ERROR","content":"The worker queue could not accept this run."}`
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	checkpoint, _ := json.Marshal(struct {
		RunID          string          `json:"run_id"`
		ConversationID string          `json:"conversation_id"`
		UserID         string          `json:"user_id"`
		Seq            int             `json:"seq"`
		Event          json.RawMessage `json:"event"`
	}{
		RunID: job.RunID, ConversationID: job.ConversationID, UserID: job.UserID,
		Event: json.RawMessage(failure),
	})
	if err := sender.PublishCheckpoint(ctx, checkpoint); err != nil {
		a.Logger.Error("could not settle rejected run", "run_id", job.RunID, "error", err)
	}
	if err := a.Events.RecordFailure(ctx, job.RunID, failure); err != nil {
		a.Logger.Warn("could not record rejected run event", "run_id", job.RunID, "error", err)
	}
	return failure
}

func (a *Application) unavailable(c *gin.Context, message string, err error) {
	a.Logger.Warn(message, "error", err)
	detail(c, http.StatusServiceUnavailable, message)
}

func (a *Application) conversationError(c *gin.Context, err error) {
	var status DependencyStatus
	if errors.As(err, &status) {
		switch int(status) {
		case http.StatusForbidden, http.StatusNotFound, http.StatusConflict, http.StatusUnprocessableEntity:
			detail(c, int(status), http.StatusText(int(status)))
			return
		}
	}
	a.unavailable(c, "Conversation service unavailable", err)
}
