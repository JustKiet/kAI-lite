package identity

import (
	"context"
	"crypto/rand"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	orm "github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent"
)

//go:embed schema.sql
var schema string

//go:embed sessions.sql
var sessionSchema string

type sqlExecutor interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

type queries struct {
	sqlExecutor
	ent *orm.Client
}

func bindQueries(q sqlExecutor) queries {
	var driver dialect.Driver = entsql.NewDriver(dialect.Postgres, entsql.Conn{ExecQuerier: q})
	if _, inTransaction := q.(*sql.Tx); inTransaction {
		driver = transactionDriver{driver}
	}
	return queries{q, orm.NewClient(orm.Driver(driver))}
}

// The outer SQL transaction owns the advisory lock, commit, and rollback.
// Ent builders that open a transaction reuse that same connection.
type transactionDriver struct{ dialect.Driver }

func (d transactionDriver) Tx(context.Context) (dialect.Tx, error) {
	return dialect.NopTx(d.Driver), nil
}

func (transactionDriver) Close() error { return nil }

type store struct {
	db   *sql.DB
	read queries
}

type transaction struct {
	*sql.Tx
	queries queries
}

func (s store) begin(ctx context.Context, options *sql.TxOptions) (*transaction, error) {
	tx, err := s.db.BeginTx(ctx, options)
	if err != nil {
		return nil, err
	}
	return &transaction{tx, bindQueries(tx)}, nil
}

type Bootstrap struct {
	Issuer, Name, Slug, Groups string
}

var slugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func Open(ctx context.Context, databaseURL string, config Bootstrap) (*sql.DB, error) {
	if databaseURL == "" || config.Issuer == "" {
		return nil, errors.New("DATABASE_URL and OIDC_ISSUER are required")
	}
	if config.Name != "" || config.Slug != "" {
		if !validName(config.Name) || !slugPattern.MatchString(config.Slug) || len(config.Slug) > 100 {
			return nil, errors.New("set a valid INITIAL_ORG_NAME and INITIAL_ORG_SLUG together")
		}
	}
	db, err := sql.Open("postgres", databaseURL)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(12)
	db.SetMaxIdleConns(4)
	db.SetConnMaxIdleTime(5 * time.Minute)
	if err := initialize(ctx, db, config); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func initialize(ctx context.Context, db *sql.DB, config Bootstrap) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(379192410611)"); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS identity_schema (version integer PRIMARY KEY)"); err != nil {
		return err
	}
	var version int
	if err = tx.QueryRowContext(ctx, "SELECT COALESCE(max(version),0) FROM identity_schema").Scan(&version); err != nil {
		return err
	}
	switch version {
	case 0:
		if _, err = tx.ExecContext(ctx, schema); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO identity_schema VALUES (1)"); err != nil {
			return err
		}
		fallthrough
	case 1:
		if _, err = tx.ExecContext(ctx, sessionSchema); err != nil {
			return err
		}
	case 2:
	default:
		return fmt.Errorf("unsupported identity schema version %d", version)
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO identity_issuer (issuer) VALUES ($1) ON CONFLICT DO NOTHING", config.Issuer); err != nil {
		return err
	}
	var issuer string
	if err = tx.QueryRowContext(ctx, "SELECT issuer FROM identity_issuer").Scan(&issuer); err != nil {
		return err
	}
	if issuer != config.Issuer {
		return errors.New("OIDC_ISSUER differs from the issuer associated with this database")
	}
	if config.Name != "" {
		if _, err = tx.ExecContext(ctx, `INSERT INTO organizations (id,name,slug) VALUES ($1,$2,$3)
			ON CONFLICT (singleton) DO NOTHING`, newID(), config.Name, config.Slug); err != nil {
			return err
		}
	}
	for _, name := range strings.Split(config.Groups, ",") {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if !validName(name) {
			return errors.New("INITIAL_GROUPS contains an invalid group name")
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO groups (id,organization_id,name)
			SELECT $1,id,$2 FROM organizations ON CONFLICT DO NOTHING`, newID(), name); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func newID() string {
	var id [16]byte
	rand.Read(id[:])
	id[6] = id[6]&0x0f | 0x40
	id[8] = id[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:])
}

// Lock the singleton membership graph before checking permissions or changing
// it. This serializes concurrent sync, invitation and admin decisions.
func (s store) membershipTx(ctx context.Context) (*transaction, error) {
	tx, err := s.begin(ctx, nil)
	if err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(379192410611)"); err != nil {
		tx.Rollback()
		return nil, err
	}
	return tx, nil
}

type principalResolver struct{ q sqlExecutor }

func (r principalResolver) BySubject(ctx context.Context, subject string) (auth.PrincipalRecord, error) {
	return r.principal(ctx, "u.subject", subject)
}

func (r principalResolver) ByUserID(ctx context.Context, id string) (auth.PrincipalRecord, error) {
	return r.principal(ctx, "u.id", id)
}

func (r principalResolver) principal(ctx context.Context, column, id string) (auth.PrincipalRecord, error) {
	var record auth.PrincipalRecord
	var status *string
	var groups []byte
	err := r.q.QueryRowContext(ctx, `SELECT u.id,u.subject,u.username,u.email,m.organization_id,m.role,m.status,
		COALESCE((SELECT jsonb_agg(jsonb_build_object('group_id',g.group_id,'role',g.role) ORDER BY g.group_id)
		FROM group_memberships g WHERE g.user_id=u.id),'[]'::jsonb)
		FROM users u LEFT JOIN org_memberships m ON m.user_id=u.id WHERE `+column+`=$1`, id).
		Scan(&record.UserID, &record.Subject, &record.Username, &record.Email, &record.OrganizationID, &record.OrgRole, &status, &groups)
	if errors.Is(err, sql.ErrNoRows) {
		return record, auth.ErrNotFound
	}
	if err != nil {
		return record, fmt.Errorf("%w: %v", auth.ErrLookup, err)
	}
	if status != nil && *status == "deactivated" {
		return record, auth.ErrDeactivated
	}
	return record, json.Unmarshal(groups, &record.Groups)
}

func rowJSON(ctx context.Context, q queries, query string, args ...any) (json.RawMessage, error) {
	var row json.RawMessage
	err := q.QueryRowContext(ctx, query, args...).Scan(&row)
	return row, err
}

func listJSON(ctx context.Context, q queries, query string, args ...any) ([]json.RawMessage, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []json.RawMessage{}
	for rows.Next() {
		var row json.RawMessage
		if err := rows.Scan(&row); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}
