package data

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/google/uuid"
)

type MessageInput struct {
	Role               string                     `json:"role"`
	Content            string                     `json:"content"`
	Metadata           map[string]json.RawMessage `json:"metadata"`
	RunID              *string                    `json:"run_id"`
	AgentID            *string                    `json:"agent_id"`
	MentionedDocuments []string                   `json:"mentioned_document_ids"`
	ToolCalls          []ToolCall                 `json:"tool_calls"`
	Citations          []Citation                 `json:"citations"`
	ToolCallID         string                     `json:"tool_call_id"`
}

type ToolCall struct {
	ID            *string                    `json:"id"`
	Name          *string                    `json:"name"`
	Arguments     map[string]json.RawMessage `json:"arguments"`
	ConnectorName *string                    `json:"connector_name"`
	ConnectorSlug *string                    `json:"connector_slug"`
}

func (call ToolCall) Valid() bool {
	return call.ID != nil && call.Name != nil && call.Arguments != nil
}

type Citation struct {
	Type    string  `json:"citation_type"`
	Title   *string `json:"title"`
	Source  *string `json:"source"`
	Content *string `json:"content"`
}

func (c Citation) Valid() bool {
	return c.Type == "document" || c.Type == "web" || c.Type == "other"
}

type Message struct {
	ID                 string
	ConversationID     string
	TurnSeq            int
	StepSeq            int
	Role               string
	Content            string
	Metadata           map[string]json.RawMessage
	MentionedDocuments []string
	Citations          []Citation
}

func (m Message) Rich(includeRoleFields bool) map[string]any {
	result := map[string]any{
		"id": m.ID, "conversation_id": m.ConversationID, "role": m.Role,
		"content": m.Content, "name": nil, "metadata": m.Metadata,
		"turn_seq": m.TurnSeq, "step_seq": m.StepSeq,
	}
	if includeRoleFields {
		switch m.Role {
		case "user":
			result["mentioned_document_ids"] = m.MentionedDocuments
		case "assistant":
			result["citations"] = m.Citations
			result["tool_calls"] = rawOrNil(m.Metadata["tool_calls"])
		case "tool":
			result["tool_call_id"] = m.toolCallID()
		}
	}
	return result
}

func (m Message) Replay() map[string]any {
	result := map[string]any{"role": m.Role, "content": m.Content}
	switch m.Role {
	case "user":
		if len(m.MentionedDocuments) > 0 {
			result["mentioned_document_ids"] = m.MentionedDocuments
		}
	case "assistant":
		var calls []ToolCall
		if json.Unmarshal(m.Metadata["tool_calls"], &calls) == nil && len(calls) > 0 {
			result["tool_calls"] = calls
		}
		if len(m.Citations) > 0 {
			result["citations"] = m.Citations
		}
		var reason string
		if json.Unmarshal(m.Metadata["stopReason"], &reason) == nil && reason != "" {
			result["interrupted"] = true
		}
	case "tool":
		result["tool_call_id"] = m.toolCallID()
	}
	return result
}

func rawOrNil(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	return raw
}

func (m Message) toolCallID() string {
	var id string
	_ = json.Unmarshal(m.Metadata["tool_call_id"], &id)
	return id
}

const messageColumns = "id, conversation_id, turn_seq, step_seq, role, content, metadata_json, citations, mentioned_document_ids"

type scanner interface {
	Scan(...any) error
}

func scanMessage(row scanner) (Message, error) {
	var m Message
	var metadata, citations, documents []byte
	if err := row.Scan(&m.ID, &m.ConversationID, &m.TurnSeq, &m.StepSeq, &m.Role,
		&m.Content, &metadata, &citations, &documents); err != nil {
		return m, err
	}
	if len(metadata) > 0 {
		if err := json.Unmarshal(metadata, &m.Metadata); err != nil {
			return m, err
		}
	}
	if len(citations) > 0 {
		if err := json.Unmarshal(citations, &m.Citations); err != nil {
			return m, err
		}
	}
	if len(documents) > 0 {
		if err := json.Unmarshal(documents, &m.MentionedDocuments); err != nil {
			return m, err
		}
	}
	return m, nil
}

func jsonValue(value any) (string, error) {
	raw, err := json.Marshal(value)
	return string(raw), err
}

func insertMessage(ctx context.Context, tx *sql.Tx, conversationID string, turn, step int, in MessageInput) (Message, error) {
	metadata := in.Metadata
	if metadata == nil {
		metadata = make(map[string]json.RawMessage)
	}
	var citations []Citation
	var documents []string
	switch in.Role {
	case "user":
		documents = in.MentionedDocuments
	case "assistant":
		if len(in.ToolCalls) > 0 {
			raw, err := json.Marshal(in.ToolCalls)
			if err != nil {
				return Message{}, err
			}
			metadata["tool_calls"] = raw
		}
		if len(in.Citations) > 0 {
			citations = in.Citations
		}
	case "tool":
		if in.ToolCallID != "" {
			raw, _ := json.Marshal(in.ToolCallID)
			metadata["tool_call_id"] = raw
		}
	}
	if len(metadata) == 0 {
		metadata = nil
	}
	metaJSON, err := jsonValue(metadata)
	if err != nil {
		return Message{}, err
	}
	citationsJSON, err := jsonValue(citations)
	if err != nil {
		return Message{}, err
	}
	documentsJSON, err := jsonValue(documents)
	if err != nil {
		return Message{}, err
	}
	id := uuid.NewString()
	_, err = tx.ExecContext(ctx, `INSERT INTO conversation_messages
		(id, conversation_id, run_id, role, content, metadata_json, citations, mentioned_document_ids, turn_seq, step_seq, created_at, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`, id, conversationID, in.RunID,
		in.Role, in.Content, metaJSON, citationsJSON, documentsJSON, turn, step)
	return Message{
		ID: id, ConversationID: conversationID, TurnSeq: turn, StepSeq: step, Role: in.Role,
		Content: in.Content, Metadata: metadata, Citations: citations, MentionedDocuments: documents,
	}, err
}

func allocateTurn(ctx context.Context, tx *sql.Tx, conversationID string) (int, error) {
	var turn int
	err := tx.QueryRowContext(ctx, `UPDATE conversations SET next_turn_seq = next_turn_seq + 1
		WHERE id = $1 RETURNING next_turn_seq - 1`, conversationID).Scan(&turn)
	return turn, databaseError(err)
}

func (s *Store) CreateMessage(ctx context.Context, id, userID string, in MessageInput) (Message, error) {
	var message Message
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		if err := lockConversation(ctx, tx, id, userID); err != nil {
			return err
		}
		if in.Role == "user" && in.RunID != nil && *in.RunID != "" {
			var runConversation, runUser string
			err := tx.QueryRowContext(ctx, "SELECT conversation_id, user_id FROM runs WHERE run_id = $1", *in.RunID).
				Scan(&runConversation, &runUser)
			switch {
			case err == nil:
				if runConversation != id || runUser != userID {
					return ErrConflict
				}
				message, err = scanMessage(tx.QueryRowContext(ctx, "SELECT "+messageColumns+` FROM conversation_messages
					WHERE conversation_id=$1 AND run_id=$2 AND role='user' ORDER BY turn_seq LIMIT 1`, id, *in.RunID))
				if errors.Is(err, sql.ErrNoRows) {
					return ErrConflict
				}
				return err
			case !errors.Is(err, sql.ErrNoRows):
				return err
			}
		}
		turn, err := allocateTurn(ctx, tx, id)
		if err != nil {
			return err
		}
		if in.Role == "user" && in.RunID != nil && *in.RunID != "" {
			result, err := tx.ExecContext(ctx, `INSERT INTO runs (run_id, conversation_id, user_id, turn_seq, agent_id, created_at)
				VALUES ($1,$2,$3,$4,$5,now()) ON CONFLICT (run_id) DO NOTHING`, *in.RunID, id, userID, turn, in.AgentID)
			if err != nil {
				return err
			}
			if count, err := result.RowsAffected(); err != nil || count == 0 {
				if err != nil {
					return err
				}
				return ErrConflict
			}
		}
		message, err = insertMessage(ctx, tx, id, turn, 0, in)
		return err
	})
	return message, err
}

func (s *Store) ListMessages(ctx context.Context, id string, limit int) ([]Message, error) {
	query := "SELECT " + messageColumns + " FROM conversation_messages WHERE conversation_id=$1"
	args := []any{id}
	if limit > 0 {
		query += " ORDER BY turn_seq DESC, step_seq DESC LIMIT $2"
		args = append(args, limit)
	} else {
		query += " ORDER BY turn_seq, step_seq"
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	messages := make([]Message, 0)
	for rows.Next() {
		message, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		messages = append(messages, message)
	}
	if limit > 0 {
		slices.Reverse(messages)
	}
	return messages, rows.Err()
}

func (s *Store) PendingTurns(ctx context.Context, id string, before int) ([]int, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT turn_seq FROM runs WHERE conversation_id=$1 AND turn_seq<$2
		AND materialized_at IS NULL AND failed_at IS NULL ORDER BY turn_seq`, id, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	pending := make([]int, 0)
	for rows.Next() {
		var turn int
		if err := rows.Scan(&turn); err != nil {
			return nil, err
		}
		pending = append(pending, turn)
	}
	return pending, rows.Err()
}

type Truncation struct {
	ConversationID  string   `json:"conversation_id"`
	FromTurn        int      `json:"from_turn_seq"`
	DeletedMessages int64    `json:"deleted_messages"`
	TombstonedRuns  int      `json:"tombstoned_runs"`
	RunIDs          []string `json:"run_ids"`
}

func (s *Store) Truncate(ctx context.Context, id, userID string, from int) (Truncation, error) {
	result := Truncation{ConversationID: id, FromTurn: from, RunIDs: []string{}}
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		if err := lockConversation(ctx, tx, id, userID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `UPDATE runs SET materialized_at=COALESCE(materialized_at,now()),
			failed_at=COALESCE(failed_at,now()) WHERE conversation_id=$1 AND turn_seq >= $2 RETURNING run_id`, id, from)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var runID string
			if err := rows.Scan(&runID); err != nil {
				return err
			}
			result.RunIDs = append(result.RunIDs, runID)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		result.TombstonedRuns = len(result.RunIDs)
		deleted, err := tx.ExecContext(ctx, "DELETE FROM conversation_messages WHERE conversation_id=$1 AND turn_seq >= $2", id, from)
		if err != nil {
			return err
		}
		result.DeletedMessages, err = deleted.RowsAffected()
		return err
	})
	return result, err
}
