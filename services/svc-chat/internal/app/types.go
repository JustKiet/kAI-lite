package app

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
)

type Query struct {
	Content            string            `json:"content" binding:"required,max=10000"`
	ConversationID     *string           `json:"conversation_id"`
	AgentID            *string           `json:"agent_id"`
	Model              *string           `json:"model"`
	ProjectID          *string           `json:"project_id"`
	MentionedDocuments []DocumentMention `json:"mentioned_documents" binding:"max=20,dive"`
	PageContext        *PageContext      `json:"page_context"`
	TitleFromMessage   bool              `json:"title_from_message"`
}

type DocumentMention struct {
	DocumentID   *string `json:"document_id" binding:"required"`
	DocumentName *string `json:"document_name" binding:"required"`
	MentionType  string  `json:"mention_type" binding:"oneof=summary page page_range"`
	PageNumber   *int    `json:"page_number"`
	StartPage    *int    `json:"start_page"`
	EndPage      *int    `json:"end_page"`
}

type PageContext struct {
	Pathname *string        `json:"pathname" binding:"required,max=512"`
	Type     *string        `json:"type" binding:"required,max=64"`
	Title    *string        `json:"title" binding:"required,max=200"`
	Summary  *string        `json:"summary" binding:"required,max=4000"`
	Data     map[string]any `json:"data"`
}

type Job struct {
	RunID              string            `json:"run_id"`
	ConversationID     string            `json:"conversation_id"`
	UserID             string            `json:"user_id"`
	AgentID            *string           `json:"agent_id"`
	TurnSeq            *int              `json:"turn_seq"`
	MentionedDocuments []DocumentMention `json:"mentioned_documents"`
	PageContext        *PageContext      `json:"page_context"`
}

type Platform interface {
	CheckAgent(context.Context, string, string) (bool, error)
	PendingDocuments(context.Context, string, []string) ([]string, error)
	CreateConversation(context.Context, string, string, string) (string, error)
	RenameConversation(context.Context, string, string, string) error
	SaveTurn(context.Context, Job, string, []string) (*int, error)
}

type Models interface {
	Moderate(context.Context, string) []string
	Title(context.Context, string) (string, error)
}

type Runs interface {
	Record(context.Context, uuid.UUID, string, time.Time) error
	Lookup(context.Context, uuid.UUID) (string, bool, error)
}

type Event struct {
	ID   string
	Data string
}

type Events interface {
	LegacyOwner(context.Context, string) (string, error)
	Read(context.Context, string, string, time.Duration, int64) ([]Event, error)
	Cancel(context.Context, string) error
	RecordFailure(context.Context, string, string) error
}

type Dispatch interface {
	Publish(context.Context, []byte) error
	PublishCheckpoint(context.Context, []byte) error
	Close()
}

var ErrRejected = errors.New("RabbitMQ refused to route or accept the job")

// DependencyStatus reports a downstream HTTP status without exposing its body.
type DependencyStatus int

func (s DependencyStatus) Error() string {
	return "platform service returned " + strconv.Itoa(int(s))
}
