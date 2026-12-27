package identity

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
)

var denied = httpError{403, "Google account is not authorized"}

func (s *server) exchange(r *http.Request) (response, error) {
	var req struct {
		Token string `json:"id_token"`
	}
	if err := decode(r, &req, true); err != nil {
		return response{}, err
	}
	if req.Token == "" {
		return response{}, auth.ErrUnauthenticated
	}
	ctx := r.Context()
	sessions := s.config.Sessions
	google, err := sessions.google(ctx, req.Token)
	if err != nil {
		return response{}, auth.ErrUnauthenticated
	}
	var legacySubject string
	if len(r.Header.Values("Authorization")) != 0 {
		if sessions.legacy == nil {
			return response{}, auth.ErrUnauthenticated
		}
		claims, err := (auth.Authenticator{Tokens: sessions.legacy}).TokenClaims(r)
		if err != nil {
			return response{}, err
		}
		legacySubject = claims.Subject
	}
	tx, err := s.membershipTx(ctx)
	if err != nil {
		return response{}, err
	}
	defer tx.Rollback()
	id, err := s.link(ctx, tx, google, legacySubject)
	if err != nil {
		return response{}, err
	}
	if err = syncGoogleProfile(ctx, tx, id, google); err != nil {
		return response{}, err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM refresh_sessions WHERE expires_at<=now()"); err != nil {
		return response{}, err
	}
	return s.issue(ctx, tx, id, time.Now().Add(30*24*time.Hour))
}

// membershipTx serializes enrollment, linking and account deactivation.
// Only a verified prior credential or explicit operator mapping can bind
// an existing account. Email is used solely for new enrollment.
func (s *server) link(ctx context.Context, tx *transaction, g auth.GoogleIdentity, legacy string) (string, error) {
	target := s.config.Sessions.links[g.Subject]
	if legacy != "" {
		p, err := (principalResolver{tx}).BySubject(ctx, legacy)
		if err != nil {
			return "", err
		}
		if target != "" && target != p.UserID {
			return "", denied
		}
		for subject, reserved := range s.config.Sessions.links {
			if reserved == p.UserID && subject != g.Subject {
				return "", denied
			}
		}
		target = p.UserID
	}
	var linked string
	err := tx.QueryRowContext(ctx, "SELECT user_id FROM google_identities WHERE subject=$1", g.Subject).Scan(&linked)
	if err == nil {
		if target != "" && linked != target {
			return "", denied
		}
		return linked, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	if target == "" {
		target, err = s.enroll(ctx, tx, g)
		if err != nil {
			return "", err
		}
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO google_identities(subject,user_id)
 SELECT $1,id FROM users WHERE id=$2 ON CONFLICT DO NOTHING`, g.Subject, target)
	if err != nil {
		return "", err
	}
	if count, err := result.RowsAffected(); err != nil {
		return "", err
	} else if count != 1 {
		return "", denied
	}
	return target, nil
}

// googleEmail returns the normalized address when Google is authoritative for
// it. For third-party mailboxes Google may have verified ownership only when
// the Google account was created.
func googleEmail(g auth.GoogleIdentity) (string, bool) {
	email := strings.ToLower(strings.TrimSpace(g.Email))
	return email, emailPattern.MatchString(email) && (strings.HasSuffix(email, "@gmail.com") || g.HostedDomain != "")
}

// syncGoogleProfile keeps the username and email of a linked account equal to
// Google's. A display name the person already has stays. An address another
// account holds is left alone, so sign-in still works.
func syncGoogleProfile(ctx context.Context, tx *transaction, id string, g auth.GoogleIdentity) error {
	email, ok := googleEmail(g)
	if !ok {
		return nil
	}
	_, err := tx.ExecContext(ctx, `UPDATE users SET username=$2,email=$2,full_name=COALESCE(full_name,NULLIF($3,''))
 WHERE id=$1 AND NOT EXISTS(SELECT FROM users WHERE lower(email)=$2 AND id<>$1)`, id, email, g.Name)
	return err
}

func (s *server) enroll(ctx context.Context, tx *transaction, g auth.GoogleIdentity) (string, error) {
	email, ok := googleEmail(g)
	if !ok {
		return "", denied
	}
	var exists, invited, hasAdmin bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT FROM users WHERE lower(email)=$1),
 EXISTS(SELECT FROM invitations WHERE email=$1 AND account_subject IS NULL AND status='pending'),
 EXISTS(SELECT FROM org_memberships WHERE role='ORG_ADMIN')`, email).Scan(&exists, &invited, &hasAdmin)
	if err != nil {
		return "", err
	}
	if exists || (!invited && (hasAdmin || email != s.config.InitialAdminEmail)) {
		return "", denied
	}
	id, subject := newID(), "kai-"+newID()
	_, err = tx.ExecContext(ctx, `INSERT INTO users(id,subject,username,email,full_name) VALUES($1,$2,$3,$3,NULLIF($4,''))`, id, subject, email, g.Name)
	if err != nil {
		return "", err
	}
	var org string
	err = tx.QueryRowContext(ctx, "SELECT id FROM organizations").Scan(&org)
	if errors.Is(err, sql.ErrNoRows) {
		// A persisted link skips enrollment on every subsequent login.
		return "", httpError{503, "Organization setup is incomplete"}
	}
	if err != nil {
		return "", err
	}
	role := auth.Member
	if !invited {
		role = auth.OrgAdmin
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO org_memberships(user_id,organization_id,role,source) VALUES($1,$2,$3,'MANUAL')`, id, org, role); err != nil {
		return "", err
	}
	if invited {
		err = acceptInvitation(ctx, tx.queries, id, org, subject, email)
	}
	return id, err
}
