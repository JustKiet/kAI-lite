package data

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/ent/conversation"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/ent/projectfolder"
	"github.com/google/uuid"
	_ "github.com/lib/pq"
)

var (
	ErrNotFound          = errors.New("resource not found")
	ErrForbidden         = errors.New("resource belongs to a different user")
	ErrConflict          = errors.New("resource state conflicts with the request")
	ErrInvalidCheckpoint = errors.New("checkpoint does not match its conversation or run")
)

//go:embed schema.sql
var schemaDDL string

type Store struct {
	db  *sql.DB
	Ent *ent.Client
}

func Open(ctx context.Context, dsn string) (*Store, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, errors.New("invalid conversation database configuration")
	}
	db.SetMaxOpenConns(12)
	db.SetMaxIdleConns(4)
	store := &Store{db: db, Ent: ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db)))}
	if err := store.transaction(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(809331301)"); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, schemaDDL)
		return err
	}); err != nil {
		_ = store.Close()
		return nil, fmt.Errorf("initialize conversation schema: %w", err)
	}
	return store, nil
}

func (s *Store) Close() error {
	return s.Ent.Close()
}

func (s *Store) transaction(ctx context.Context, work func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := work(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func databaseError(err error) error {
	switch {
	case errors.Is(err, sql.ErrNoRows), ent.IsNotFound(err):
		return ErrNotFound
	case ent.IsConstraintError(err):
		return ErrConflict
	default:
		return err
	}
}

func (s *Store) Project(ctx context.Context, id, userID string) (*ent.ProjectFolder, error) {
	project, err := s.Ent.ProjectFolder.Get(ctx, id)
	if err != nil {
		return nil, databaseError(err)
	}
	if project.UserID != userID {
		return nil, ErrForbidden
	}
	return project, nil
}

func (s *Store) ListProjects(ctx context.Context, userID string) ([]*ent.ProjectFolder, error) {
	return s.Ent.ProjectFolder.Query().Where(projectfolder.UserIDEQ(userID)).
		Order(ent.Desc(projectfolder.FieldCreatedAt)).All(ctx)
}

func (s *Store) CreateProject(ctx context.Context, userID, name string) (*ent.ProjectFolder, error) {
	return s.Ent.ProjectFolder.Create().SetID(uuid.NewString()).SetUserID(userID).SetName(name).Save(ctx)
}

func (s *Store) UpdateProject(ctx context.Context, id, userID string, name *string) (*ent.ProjectFolder, error) {
	project, err := s.Project(ctx, id, userID)
	if err != nil || name == nil {
		return project, err
	}
	project, err = project.Update().SetName(*name).Save(ctx)
	return project, databaseError(err)
}

func (s *Store) DeleteProject(ctx context.Context, id, userID string) error {
	if _, err := s.Project(ctx, id, userID); err != nil {
		return err
	}
	return databaseError(s.Ent.ProjectFolder.DeleteOneID(id).Exec(ctx))
}

func (s *Store) Conversation(ctx context.Context, id, userID string) (*ent.Conversation, error) {
	thread, err := s.Ent.Conversation.Get(ctx, id)
	if err != nil {
		return nil, databaseError(err)
	}
	if thread.UserID != userID {
		return nil, ErrForbidden
	}
	return thread, nil
}

func (s *Store) ListConversations(ctx context.Context, userID string, projectID *string) ([]*ent.Conversation, error) {
	query := s.Ent.Conversation.Query().Where(conversation.UserIDEQ(userID))
	if projectID != nil {
		query.Where(conversation.ProjectIDEQ(*projectID))
	}
	return query.Order(ent.Desc(conversation.FieldCreatedAt)).All(ctx)
}

func (s *Store) CreateConversation(ctx context.Context, userID, title string, projectID *string, metadata map[string]json.RawMessage) (*ent.Conversation, error) {
	if projectID != nil {
		if _, err := s.Project(ctx, *projectID, userID); err != nil {
			return nil, err
		}
	}
	thread, err := s.Ent.Conversation.Create().SetID(uuid.NewString()).SetTitle(title).
		SetUserID(userID).SetNillableProjectID(projectID).SetMetadataJSON(metadata).Save(ctx)
	return thread, databaseError(err)
}

type ConversationPatch struct {
	Title      *string
	Metadata   map[string]json.RawMessage
	ProjectID  *string
	SetProject bool
}

func (s *Store) UpdateConversation(ctx context.Context, id, userID string, patch ConversationPatch) (*ent.Conversation, error) {
	thread, err := s.Conversation(ctx, id, userID)
	if err != nil {
		return nil, err
	}
	update := thread.Update().SetNillableTitle(patch.Title)
	if patch.Metadata != nil {
		update.SetMetadataJSON(patch.Metadata)
	}
	if patch.SetProject {
		if patch.ProjectID == nil {
			update.ClearProjectID()
		} else {
			if _, err := s.Project(ctx, *patch.ProjectID, userID); err != nil {
				return nil, err
			}
			update.SetProjectID(*patch.ProjectID)
		}
	}
	if patch.Title == nil && patch.Metadata == nil && !patch.SetProject {
		return thread, nil
	}
	thread, err = update.Save(ctx)
	return thread, databaseError(err)
}

func (s *Store) BindSandbox(ctx context.Context, id, userID string, sandboxID *string) error {
	thread, err := s.Conversation(ctx, id, userID)
	if err != nil {
		return err
	}
	update := thread.Update()
	if sandboxID == nil {
		update.ClearSandboxID()
	} else {
		update.SetSandboxID(*sandboxID)
	}
	return databaseError(update.Exec(ctx))
}

func (s *Store) DeleteConversation(ctx context.Context, id, userID string) (*string, error) {
	var sandboxID *string
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		if err := lockConversation(ctx, tx, id, userID); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "DELETE FROM conversations WHERE id = $1 RETURNING sandbox_id", id).
			Scan(&sandboxID)
	})
	return sandboxID, err
}

func lockConversation(ctx context.Context, tx *sql.Tx, id, userID string) error {
	var owner string
	if err := tx.QueryRowContext(ctx, "SELECT user_id FROM conversations WHERE id = $1 FOR UPDATE", id).Scan(&owner); err != nil {
		return databaseError(err)
	}
	if owner != userID {
		return ErrForbidden
	}
	return nil
}

type ActiveRun struct {
	RunID     string    `json:"run_id"`
	TurnSeq   int       `json:"turn_seq"`
	StartedAt time.Time `json:"started_at"`
}

func (s *Store) ActiveRuns(ctx context.Context, userID string, window time.Duration) (map[string]ActiveRun, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT ON (conversation_id) conversation_id, run_id, turn_seq, created_at
		FROM runs WHERE user_id = $1 AND materialized_at IS NULL AND failed_at IS NULL AND created_at >= $2
		ORDER BY conversation_id, created_at DESC, turn_seq DESC`, userID, time.Now().Add(-window))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	runs := make(map[string]ActiveRun)
	for rows.Next() {
		var id string
		var run ActiveRun
		if err := rows.Scan(&id, &run.RunID, &run.TurnSeq, &run.StartedAt); err != nil {
			return nil, err
		}
		runs[id] = run
	}
	return runs, rows.Err()
}
