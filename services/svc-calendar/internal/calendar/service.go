package calendar

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent"
	"github.com/fernet/fernet-go"
	"github.com/lib/pq"
)

//go:embed schema.sql
var schemaSQL string

type Service struct {
	db     *ent.Client
	key    *fernet.Key
	logger *slog.Logger
}

func Open(ctx context.Context, dsn, encryptionKey string, logger *slog.Logger) (*Service, error) {
	if encryptionKey == "" {
		return nil, errors.New("CALENDAR_ENCRYPTION_KEY is required")
	}
	key, err := fernet.DecodeKey(encryptionKey)
	if err != nil {
		return nil, errors.New("CALENDAR_ENCRYPTION_KEY must be a Fernet key")
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, errors.New("invalid calendar database configuration")
	}
	db.SetMaxOpenConns(12)
	db.SetMaxIdleConns(4)
	if err := initializeSchema(ctx, db); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("initialize calendar schema: %w", err)
	}
	return &Service{db: ent.NewClient(ent.Driver(entsql.OpenDB(dialect.Postgres, db))), key: key, logger: logger}, nil
}

func initializeSchema(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(809331305)"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, schemaSQL); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) Close() error {
	return s.db.Close()
}

type operation struct {
	ctx    context.Context
	db     *ent.Client
	key    *fernet.Key
	userID string
	email  string
}

func run[T any](ctx context.Context, s *Service, userID, email string, write bool, fn func(operation) (T, error)) (T, error) {
	var zero T
	op := operation{ctx: ctx, db: s.db, key: s.key, userID: userID, email: email}
	if !write {
		return fn(op)
	}

	tx, err := s.db.Tx(ctx)
	if err != nil {
		return zero, err
	}
	defer tx.Rollback()
	// Serialize one user's mutations across replicas, including setup and series edits.
	if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(809331306, hashtext($1))", userID); err != nil {
		return zero, err
	}
	op.db = tx.Client()
	result, err := fn(op)
	if err != nil {
		return zero, err
	}
	return result, tx.Commit()
}

type requestError struct {
	status  int
	message string
}

func (e requestError) Error() string { return e.message }

func invalid(message string) error { return requestError{http.StatusUnprocessableEntity, message} }
func bad(message string) error     { return requestError{http.StatusBadRequest, message} }
func missing(resource string) error {
	return requestError{http.StatusNotFound, resource + " not found"}
}

func find[T any](result T, err error, resource string) (T, error) {
	if ent.IsNotFound(err) {
		err = missing(resource)
	}
	return result, err
}

func (s *Service) problem(ctx context.Context, err error) requestError {
	var problem requestError
	var dbError *pq.Error
	switch {
	case errors.As(err, &problem):
		return problem
	case errors.Is(err, auth.ErrUnauthenticated):
		return requestError{http.StatusUnauthorized, "Valid credentials are required"}
	case errors.Is(err, auth.ErrNotFound):
		return requestError{http.StatusNotFound, "Account not provisioned"}
	case errors.Is(err, auth.ErrDeactivated):
		return requestError{http.StatusForbidden, "Account deactivated"}
	case errors.Is(err, auth.ErrLookup):
		return requestError{http.StatusServiceUnavailable, "Identity service unavailable"}
	case errors.As(err, &dbError):
		switch dbError.Code {
		case "23505":
			return requestError{http.StatusConflict, "A calendar resource with those details already exists"}
		case "22001", "22021", "22P02", "23514":
			return requestError{http.StatusUnprocessableEntity, "A calendar field has an invalid value"}
		}
	}
	if ent.IsValidationError(err) {
		return requestError{http.StatusUnprocessableEntity, "A calendar field has an invalid value"}
	}
	if s.logger != nil {
		s.logger.ErrorContext(ctx, "calendar request failed", "error_type", fmt.Sprintf("%T", err))
	}
	return requestError{http.StatusInternalServerError, "Calendar service request failed"}
}
