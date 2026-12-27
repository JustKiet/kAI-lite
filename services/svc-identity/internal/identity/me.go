package identity

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	orm "github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/organization"
	"github.com/lib/pq"
)

func (s *server) sync(r *http.Request) (response, error) {
	claims, err := s.auth.TokenClaims(r)
	if err != nil {
		return response{}, err
	}
	// Local sessions already refer to a provisioned user. Never replay
	// provider group sync against locally managed memberships.
	if s.config.Sessions != nil {
		p, err := (principalResolver{s.db}).BySubject(r.Context(), claims.Subject)
		if err != nil {
			return response{}, err
		}
		return s.me(r, s.read, auth.Principal{PrincipalRecord: p})
	}
	ctx := r.Context()
	tx, err := s.membershipTx(ctx)
	if err != nil {
		return response{}, err
	}
	defer tx.Rollback()
	var userID string
	username := claims.Username
	if username == "" {
		username = claims.Subject
	}
	err = tx.QueryRowContext(ctx, `INSERT INTO users (id,subject,username,email,full_name)
		VALUES ($1,$2,$3,NULLIF($4,''),NULLIF($5,''))
		ON CONFLICT (subject) DO UPDATE SET username=excluded.username,email=excluded.email
		WHERE (users.username, users.email) IS DISTINCT FROM (excluded.username, excluded.email)
		RETURNING id`, newID(), claims.Subject, username, claims.Email, claims.Name).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, "SELECT id FROM users WHERE subject=$1", claims.Subject).Scan(&userID)
	}
	if err != nil {
		return response{}, err
	}

	orgID, err := tx.queries.ent.Organization.Query().Where(organization.SingletonEQ(true)).OnlyID(ctx)
	if err == nil {
		err = s.syncMembership(ctx, tx.queries, userID, orgID, claims)
	} else if orm.IsNotFound(err) {
		err = nil
	}
	if err != nil {
		return response{}, err
	}
	p, err := (principalResolver{tx}).ByUserID(ctx, userID)
	if err != nil {
		return response{}, err
	}
	result, err := s.me(r, tx.queries, auth.Principal{PrincipalRecord: p})
	if err != nil {
		return response{}, err
	}
	return result, tx.Commit()
}

func (s *server) syncMembership(ctx context.Context, tx queries, userID, orgID string, claims auth.TokenClaims) error {
	role := auth.Member
	groups := make([]string, 0, len(claims.Groups))
	for _, raw := range claims.Groups {
		group := strings.TrimLeft(strings.ToLower(strings.TrimSpace(raw)), "/")
		if group != "" {
			groups = append(groups, group)
		}
		if group == "org_admin" {
			role = auth.OrgAdmin
		}
	}
	email := ""
	if claims.EmailVerified {
		email = strings.ToLower(strings.TrimSpace(claims.Email))
		if email != "" && email == s.config.InitialAdminEmail {
			role = auth.OrgAdmin
		}
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO org_memberships (user_id,organization_id,role,source)
		VALUES ($1,$2,$3,'IDP') ON CONFLICT (user_id) DO UPDATE SET role=excluded.role
		WHERE org_memberships.source='IDP' AND org_memberships.status='active'
		AND org_memberships.role<>excluded.role`, userID, orgID, role)
	if err != nil {
		return err
	}
	var active bool
	if err := tx.QueryRowContext(ctx, `SELECT status='active' AND NOT EXISTS (SELECT FROM invitations WHERE account_subject=$2 AND status='revoked')
		FROM org_memberships WHERE user_id=$1`, userID, claims.Subject).Scan(&active); err != nil {
		return err
	}
	if !active {
		return auth.ErrDeactivated
	}
	if err := acceptInvitation(ctx, tx, userID, orgID, claims.Subject, email); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM group_memberships m USING groups g
		WHERE m.user_id=$1 AND m.group_id=g.id AND m.source='IDP' AND m.role<>'GROUP_ADMIN' AND NOT (lower(g.name)=ANY($2))`,
		userID, pq.Array(groups)); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO group_memberships (user_id,group_id,role,source)
		SELECT $1,g.id,'MEMBER','IDP' FROM groups g
		WHERE g.organization_id=$2 AND lower(g.name)=ANY($3)
		AND NOT EXISTS (SELECT FROM group_exclusions e WHERE e.user_id=$1 AND e.group_id=g.id)
		ON CONFLICT DO NOTHING`, userID, orgID, pq.Array(groups))
	return err
}

func acceptInvitation(ctx context.Context, q queries, userID, orgID, subject, verifiedEmail string) error {
	var role string
	var groupIDs pq.StringArray
	err := q.QueryRowContext(ctx, `UPDATE invitations SET status='accepted',accepted_user_id=$1,accepted_at=now()
		WHERE id=(SELECT id FROM invitations WHERE organization_id=$2 AND status='pending'
		AND (account_subject=$3 OR (account_subject IS NULL AND email=$4))
		ORDER BY account_subject IS NULL LIMIT 1) RETURNING role,group_ids`, userID, orgID, subject, verifiedEmail).
		Scan(&role, &groupIDs)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err = q.ExecContext(ctx, "UPDATE org_memberships SET role=$2,source='MANUAL' WHERE user_id=$1", userID, role); err != nil {
		return err
	}
	if _, err = q.ExecContext(ctx, "DELETE FROM group_exclusions WHERE user_id=$1 AND group_id=ANY($2)", userID, groupIDs); err != nil {
		return err
	}
	_, err = q.ExecContext(ctx, `INSERT INTO group_memberships (user_id,group_id,role,source)
		SELECT $1,id,'MEMBER','MANUAL' FROM groups WHERE organization_id=$2 AND id=ANY($3)
		ON CONFLICT (user_id,group_id) DO UPDATE SET source='MANUAL'`, userID, orgID, groupIDs)
	return err
}

func (s *server) me(r *http.Request, q queries, p auth.Principal) (response, error) {
	body := object{
		"id": p.UserID, "username": p.Username, "email": p.Email, "organization_id": p.OrganizationID,
		"org_role": p.OrgRole, "group_memberships": p.Groups,
	}
	profile, err := q.ent.User.Get(r.Context(), p.UserID)
	if err != nil {
		return response{}, err
	}
	var birthDate *string
	if profile.DateOfBirth != nil {
		date := profile.DateOfBirth.Format(time.DateOnly)
		birthDate = &date
	}
	body["full_name"], body["date_of_birth"], body["created_at"] = profile.FullName, birthDate, profile.CreatedAt
	settings, err := getSettings(r.Context(), q, p.UserID)
	body["settings"] = settings
	return ok(body), err
}

func (s *server) updateMe(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct {
		FullName    *string `json:"full_name"`
		DateOfBirth *string `json:"date_of_birth"`
	}
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if body.FullName != nil && utf8.RuneCountInString(*body.FullName) > 255 {
		return response{}, invalid("full_name must be at most 255 characters")
	}
	update := q.ent.User.UpdateOneID(p.UserID)
	if name := body.FullName; name != nil {
		if *name == "" {
			update.ClearFullName()
		} else {
			update.SetFullName(*name)
		}
	}
	if body.DateOfBirth != nil {
		date, err := time.Parse(time.DateOnly, *body.DateOfBirth)
		if err != nil || date.Year() == 0 {
			return response{}, invalid("date_of_birth must be a calendar date (YYYY-MM-DD)")
		}
		update.SetDateOfBirth(date)
	}
	if body.FullName != nil || body.DateOfBirth != nil {
		if err := update.Exec(r.Context()); err != nil {
			return response{}, err
		}
	}
	return s.me(r, q, p)
}

func (s *server) scopes(r *http.Request, q queries, p auth.Principal) (response, error) {
	groupIDs := p.GroupIDs()
	scopes, err := listJSON(r.Context(), q, `SELECT jsonb_build_object('scope_type',kind,'scope_id',id,'label',name) FROM (
		SELECT 0 AS position,'PERSONAL' AS kind,$1::text AS id,'Personal' AS name
		UNION ALL SELECT 1,'ORG',id,name FROM organizations WHERE id=$2
		UNION ALL SELECT 2,'GROUP',id,name FROM groups WHERE id=ANY($3)
		) scope ORDER BY position,name,id`, p.UserID, p.OrganizationID, pq.Array(groupIDs))
	return ok(object{"organization_id": p.OrganizationID, "org_role": p.OrgRole, "group_ids": groupIDs, "scopes": scopes}), err
}
