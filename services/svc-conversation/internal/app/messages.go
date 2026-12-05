package app

import (
	"context"
	"math"
	"net/http"
	"strconv"

	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	"github.com/gin-gonic/gin"
)

func (a *Application) listMessages(c *gin.Context) {
	ctx, id, userID := c.Request.Context(), c.Param("id"), principal(c).UserID
	limit := a.config.HistoryLimit
	if raw, exists := c.GetQuery("limit"); exists {
		requested, err := strconv.Atoi(raw)
		if err != nil || requested < 1 {
			invalid(c, "limit", "Limit must be a positive integer")
			return
		}
		limit = min(limit, requested)
	}
	if _, err := a.store.Conversation(ctx, id, userID); err != nil {
		a.fail(c, err)
		return
	}
	messages, err := a.store.ListMessages(ctx, id, limit)
	if err != nil {
		a.fail(c, err)
		return
	}
	output := make([]map[string]any, 0, len(messages))
	for _, message := range messages {
		output = append(output, message.Replay())
	}
	c.JSON(http.StatusOK, output)
}

func (a *Application) listRichMessages(c *gin.Context) {
	ctx, id, userID := c.Request.Context(), c.Param("id"), principal(c).UserID
	if _, err := a.store.Conversation(ctx, id, userID); err != nil {
		a.fail(c, err)
		return
	}
	output, err := a.richMessages(ctx, id, userID, true)
	a.respond(c, http.StatusOK, output, err)
}

func (a *Application) richMessages(ctx context.Context, id, userID string, includeRoleFields bool) ([]map[string]any, error) {
	messages, err := a.store.ListMessages(ctx, id, 0)
	if err != nil {
		return nil, err
	}
	if err := a.artifacts.Enrich(ctx, messages, userID); err != nil {
		return nil, err
	}
	output := make([]map[string]any, 0, len(messages))
	for _, message := range messages {
		output = append(output, message.Rich(includeRoleFields))
	}
	return output, nil
}

func (a *Application) createMessage(c *gin.Context) {
	var body data.MessageInput
	if !decode(c, &body) {
		return
	}
	switch body.Role {
	case "user", "assistant", "tool", "system":
	default:
		invalid(c, "role", "Expected a user, assistant, tool, or system role")
		return
	}
	if (body.RunID != nil && len(*body.RunID) > 64) || (body.AgentID != nil && len(*body.AgentID) > 36) {
		invalid(c, "body", "Run or agent ID is too long")
		return
	}
	for _, toolCall := range body.ToolCalls {
		if !toolCall.Valid() {
			invalid(c, "tool_calls", "Tool calls require id, name, and arguments")
			return
		}
	}
	for _, citation := range body.Citations {
		if !citation.Valid() {
			invalid(c, "citations", "Unknown citation type")
			return
		}
	}
	message, err := a.store.CreateMessage(c.Request.Context(), c.Param("id"), principal(c).UserID, body)
	a.respond(c, http.StatusCreated, message.Rich(true), err)
}

func (a *Application) turnsSettled(c *gin.Context) {
	before, err := strconv.ParseInt(c.Query("before_turn_seq"), 10, 32)
	if err != nil || before < 1 {
		invalid(c, "before_turn_seq", "Expected a positive turn sequence")
		return
	}
	ctx, id, userID := c.Request.Context(), c.Param("id"), principal(c).UserID
	if _, err := a.store.Conversation(ctx, id, userID); err != nil {
		a.fail(c, err)
		return
	}
	pending, err := a.store.PendingTurns(ctx, id, int(before))
	a.respond(c, http.StatusOK, gin.H{"settled": len(pending) == 0, "pending_turns": pending}, err)
}

func (a *Application) truncate(c *gin.Context) {
	var body struct {
		FromTurn int `json:"from_turn_seq"`
	}
	if !decode(c, &body) {
		return
	}
	if body.FromTurn < 1 || body.FromTurn > math.MaxInt32 {
		invalid(c, "from_turn_seq", "Expected a positive turn sequence")
		return
	}
	result, err := a.store.Truncate(c.Request.Context(), c.Param("id"), principal(c).UserID, body.FromTurn)
	a.respond(c, http.StatusOK, result, err)
}
