package data

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strings"

	"github.com/google/uuid"
)

type Checkpoint struct {
	RunID          string          `json:"run_id"`
	ConversationID string          `json:"conversation_id"`
	UserID         string          `json:"user_id"`
	Seq            int             `json:"seq"`
	Payload        json.RawMessage `json:"event"`
}

type checkpointEvent struct {
	Type          string            `json:"type"`
	Content       string            `json:"content"`
	ToolCalls     []ToolCall        `json:"tool_calls"`
	ToolCallID    string            `json:"tool_call_id"`
	Citations     []Citation        `json:"citations"`
	ContentBlocks []json.RawMessage `json:"content_blocks"`
	Artifacts     []json.RawMessage `json:"artifacts"`
	StopReason    *string           `json:"stop_reason"`
}

func ParseCheckpoint(raw []byte) (Checkpoint, error) {
	var checkpoint Checkpoint
	if err := json.Unmarshal(raw, &checkpoint); err != nil {
		return checkpoint, err
	}
	if checkpoint.RunID == "" || len(checkpoint.RunID) > 64 ||
		checkpoint.ConversationID == "" || len(checkpoint.ConversationID) > 36 ||
		checkpoint.UserID == "" || len(checkpoint.UserID) > 36 ||
		checkpoint.Seq < 0 || checkpoint.Seq >= math.MaxInt32 {
		return checkpoint, ErrInvalidCheckpoint
	}
	_, err := parseEvent(checkpoint.Payload)
	return checkpoint, err
}

func parseEvent(raw json.RawMessage) (checkpointEvent, error) {
	var event checkpointEvent
	if err := json.Unmarshal(raw, &event); err != nil {
		return event, err
	}
	switch event.Type {
	case "START", "CUSTOM", "DELTA", "TOOL_CALL", "TOOL_RESULT", "COMPLETED", "CITATIONS", "ARTIFACT", "ERROR":
	default:
		return event, ErrInvalidCheckpoint
	}
	for _, call := range event.ToolCalls {
		if !call.Valid() {
			return event, ErrInvalidCheckpoint
		}
	}
	for _, citation := range event.Citations {
		if !citation.Valid() {
			return event, ErrInvalidCheckpoint
		}
	}
	for _, raw := range event.Artifacts {
		var artifact struct {
			BlobID *string `json:"blob_id"`
			Name   *string `json:"name"`
			MIME   *string `json:"mime"`
			Size   *int64  `json:"size"`
			Kind   string  `json:"kind"`
		}
		if json.Unmarshal(raw, &artifact) != nil || artifact.BlobID == nil || artifact.Name == nil ||
			artifact.MIME == nil || artifact.Size == nil || (artifact.Kind != "image" && artifact.Kind != "file") {
			return event, ErrInvalidCheckpoint
		}
	}
	for _, raw := range event.ContentBlocks {
		var block struct {
			Kind    string            `json:"kind"`
			ID      *string           `json:"id"`
			Content *string           `json:"content"`
			BlobID  *string           `json:"blobId"`
			Steps   []json.RawMessage `json:"steps"`
		}
		if json.Unmarshal(raw, &block) != nil || block.ID == nil {
			return event, ErrInvalidCheckpoint
		}
		switch block.Kind {
		case "text":
			if block.Content != nil {
				continue
			}
		case "image":
			if block.BlobID != nil {
				continue
			}
		case "trace":
			if block.Steps != nil {
				continue
			}
		}
		return event, ErrInvalidCheckpoint
	}
	return event, nil
}

func (s *Store) HandleCheckpoint(ctx context.Context, checkpoint Checkpoint) error {
	event, err := parseEvent(checkpoint.Payload)
	if err != nil {
		return ErrInvalidCheckpoint
	}
	return s.transaction(ctx, func(tx *sql.Tx) error {
		if err := lockConversation(ctx, tx, checkpoint.ConversationID, checkpoint.UserID); err != nil {
			return err
		}
		var owner, conversationID string
		var turn int
		var materialized sql.NullTime
		err := tx.QueryRowContext(ctx, `SELECT user_id, conversation_id, turn_seq, materialized_at
			FROM runs WHERE run_id=$1`, checkpoint.RunID).Scan(&owner, &conversationID, &turn, &materialized)
		hasRun := err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if hasRun && (owner != checkpoint.UserID || conversationID != checkpoint.ConversationID) {
			return ErrInvalidCheckpoint
		}
		write, err := tx.ExecContext(ctx, `INSERT INTO checkpoints
			(id,run_id,conversation_id,user_id,seq,event_type,payload,created_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT (run_id,seq) DO NOTHING`,
			uuid.NewString(), checkpoint.RunID, checkpoint.ConversationID, checkpoint.UserID,
			checkpoint.Seq, event.Type, string(checkpoint.Payload))
		if err != nil {
			return err
		}
		inserted, err := write.RowsAffected()
		if err != nil {
			return err
		}
		if inserted == 0 {
			// Use the durable event on redelivery. A different payload at the
			// same sequence must never change the already recorded outcome.
			var payload json.RawMessage
			err := tx.QueryRowContext(ctx, `SELECT payload FROM checkpoints
				WHERE run_id=$1 AND seq=$2 AND conversation_id=$3 AND user_id=$4`,
				checkpoint.RunID, checkpoint.Seq, checkpoint.ConversationID, checkpoint.UserID).Scan(&payload)
			if errors.Is(err, sql.ErrNoRows) {
				return ErrInvalidCheckpoint
			}
			if err != nil {
				return err
			}
			event, err = parseEvent(payload)
			if err != nil {
				return ErrInvalidCheckpoint
			}
		}
		switch event.Type {
		case "ERROR":
			return markFailed(ctx, tx, checkpoint.RunID)
		case "COMPLETED":
			if materialized.Valid {
				return nil
			}
			if !hasRun {
				err := tx.QueryRowContext(ctx, `SELECT turn_seq FROM conversation_messages
					WHERE run_id=$1 AND conversation_id=$2 AND role='user' ORDER BY turn_seq LIMIT 1`,
					checkpoint.RunID, checkpoint.ConversationID).Scan(&turn)
				if errors.Is(err, sql.ErrNoRows) {
					turn, err = allocateTurn(ctx, tx, checkpoint.ConversationID)
				}
				if err != nil {
					return err
				}
			}
			return materialize(ctx, tx, checkpoint, turn, event.StopReason != nil)
		}
		return nil
	})
}

func (s *Store) FailUnreadableCheckpoint(ctx context.Context, runID string) error {
	return markFailed(ctx, s.db, runID)
}

type executor interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func markFailed(ctx context.Context, db executor, runID string) error {
	_, err := db.ExecContext(ctx, `UPDATE runs SET failed_at=now()
		WHERE run_id=$1 AND materialized_at IS NULL AND failed_at IS NULL`, runID)
	return err
}

type recordedEvent struct {
	Seq   int
	Event checkpointEvent
}

func materialize(ctx context.Context, tx *sql.Tx, checkpoint Checkpoint, turn int, interrupted bool) error {
	// The transaction also holds the conversation row lock used by truncation.
	var claimed string
	err := tx.QueryRowContext(ctx, `INSERT INTO runs (run_id,conversation_id,user_id,turn_seq,created_at,materialized_at)
		VALUES ($1,$2,$3,$4,now(),now()) ON CONFLICT (run_id) DO UPDATE SET materialized_at=now()
		WHERE runs.materialized_at IS NULL AND runs.conversation_id=EXCLUDED.conversation_id
		  AND runs.user_id=EXCLUDED.user_id RETURNING run_id`,
		checkpoint.RunID, checkpoint.ConversationID, checkpoint.UserID, turn).Scan(&claimed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	events, err := readEvents(ctx, tx, checkpoint)
	if err != nil {
		return err
	}
	answered := make(map[string]bool)
	if interrupted {
		for _, record := range events {
			if record.Event.Type == "TOOL_RESULT" && record.Event.ToolCallID != "" {
				answered[record.Event.ToolCallID] = true
			}
		}
	}
	for _, record := range events {
		event := record.Event
		message := MessageInput{RunID: &checkpoint.RunID, Content: event.Content}
		switch event.Type {
		case "TOOL_CALL":
			message.Role = "assistant"
			for _, call := range event.ToolCalls {
				if !interrupted || answered[*call.ID] {
					message.ToolCalls = append(message.ToolCalls, call)
				}
			}
			if interrupted && len(event.ToolCalls) > 0 && len(message.ToolCalls) == 0 && strings.TrimSpace(event.Content) == "" {
				continue
			}
		case "TOOL_RESULT":
			message.Role, message.ToolCallID = "tool", event.ToolCallID
		case "COMPLETED":
			message.Role, message.Citations = "assistant", event.Citations
			message.Metadata, err = completionMetadata(event)
			if err != nil {
				return err
			}
		default:
			continue
		}
		if _, err := insertMessage(ctx, tx, checkpoint.ConversationID, turn, record.Seq+1, message); err != nil {
			return err
		}
	}
	return nil
}

func readEvents(ctx context.Context, tx *sql.Tx, checkpoint Checkpoint) ([]recordedEvent, error) {
	rows, err := tx.QueryContext(ctx, `SELECT seq,payload FROM checkpoints
		WHERE run_id=$1 AND conversation_id=$2 AND user_id=$3 AND seq<=$4 ORDER BY seq`,
		checkpoint.RunID, checkpoint.ConversationID, checkpoint.UserID, checkpoint.Seq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var events []recordedEvent
	for rows.Next() {
		var seq int
		var payload json.RawMessage
		if err := rows.Scan(&seq, &payload); err != nil {
			return nil, err
		}
		event, err := parseEvent(payload)
		if err != nil {
			return nil, ErrInvalidCheckpoint
		}
		events = append(events, recordedEvent{Seq: seq, Event: event})
	}
	return events, rows.Err()
}

func completionMetadata(event checkpointEvent) (map[string]json.RawMessage, error) {
	metadata := make(map[string]json.RawMessage)
	if event.StopReason != nil {
		reason := *event.StopReason
		if reason == "" {
			reason = "cancelled"
		}
		metadata["stopReason"], _ = json.Marshal(reason)
	}
	if len(event.ContentBlocks) > 0 {
		raw, err := json.Marshal(event.ContentBlocks)
		if err != nil {
			return nil, err
		}
		metadata["contentBlocks"] = raw
	}
	if len(event.Artifacts) > 0 {
		artifacts := make([]map[string]json.RawMessage, 0, len(event.Artifacts))
		for _, raw := range event.Artifacts {
			var ref map[string]json.RawMessage
			if err := json.Unmarshal(raw, &ref); err != nil {
				return nil, err
			}
			delete(ref, "url")
			artifacts = append(artifacts, ref)
		}
		raw, err := json.Marshal(artifacts)
		if err != nil {
			return nil, err
		}
		metadata["artifacts"] = raw
	}
	return metadata, nil
}
