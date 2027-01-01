package database

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/ent"
	_ "github.com/lib/pq"
)

//go:embed schema.sql
var schemaDDL string

func Open(ctx context.Context, dsn string) (*ent.Client, error) {
	client, _, err := OpenWithPool(ctx, dsn)
	return client, err
}

// OpenWithPool exposes the same pool for row-locked provider transactions.
// Closing the Ent client also closes the pool.
func OpenWithPool(ctx context.Context, dsn string) (*ent.Client, *sql.DB, error) {
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, nil, errors.New("invalid agent database configuration")
	}
	db.SetMaxOpenConns(12)
	db.SetMaxIdleConns(4)
	tx, err := db.BeginTx(ctx, nil)
	if err == nil {
		defer tx.Rollback()
		_, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(809331201)")
		if err == nil {
			_, err = tx.ExecContext(ctx, schemaDDL)
		}
		if err == nil {
			err = tx.Commit()
		}
	}
	if err != nil {
		_ = db.Close()
		return nil, nil, err
	}
	return ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db))), db, nil
}
