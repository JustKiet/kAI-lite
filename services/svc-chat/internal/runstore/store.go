package runstore

import (
	"context"
	"database/sql"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/ent/runowner"
	"github.com/google/uuid"
	_ "github.com/lib/pq"
)

type Store struct {
	client *ent.Client
}

func Open(ctx context.Context, dsn string) (*Store, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, err
	}
	client := ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db)))
	if err := migrate(ctx, db, client); err != nil {
		_ = client.Close()
		return nil, err
	}
	return &Store{client: client}, nil
}

// Serialize startup schema inspection and creation across Chat replicas.
func migrate(ctx context.Context, db *sql.DB, client *ent.Client) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(809331301)"); err != nil {
		return err
	}
	return client.Schema.Create(ctx)
}

func (s *Store) Close() error { return s.client.Close() }

func (s *Store) Record(ctx context.Context, id uuid.UUID, user string, expires time.Time) error {
	return s.client.RunOwner.Create().SetID(id).SetUserID(user).SetExpiresAt(expires).Exec(ctx)
}

// Lookup distinguishes an absent record (eligible for legacy Redis fallback)
// from an expired record (ineligible regardless of Redis).
func (s *Store) Lookup(ctx context.Context, id uuid.UUID) (owner string, found bool, err error) {
	run, err := s.client.RunOwner.Get(ctx, id)
	if ent.IsNotFound(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if !time.Now().Before(run.ExpiresAt) {
		return "", true, nil
	}
	return run.UserID, true, nil
}

func (s *Store) Prune(ctx context.Context) error {
	_, err := s.client.RunOwner.Delete().Where(runowner.ExpiresAtLTE(time.Now())).Exec(ctx)
	return err
}
