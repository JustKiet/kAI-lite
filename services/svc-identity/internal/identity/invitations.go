package identity

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/lib/pq"
)

const invitationJSON = "jsonb_build_object('id',id,'email',email,'role',role,'group_ids',group_ids,'status',status," +
	"'invited_by',invited_by,'account_created',account_subject IS NOT NULL,'created_at',created_at,'accepted_at',accepted_at)"

func (s *server) invitations(r *http.Request, q queries, p auth.Principal) (response, error) {
	closed, err := boolQuery(r, "include_closed")
	if err != nil {
		return response{}, err
	}
	data, err := listJSON(r.Context(), q, "SELECT "+invitationJSON+` FROM invitations
		WHERE organization_id=$1 AND ($2 OR status='pending') ORDER BY created_at DESC,id`, p.OrganizationID, closed)
	return ok(object{"invitations": data, "account_creation": s.config.Accounts != nil}), err
}

var emailPattern = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)

func (s *server) createInvitation(r *http.Request) (response, error) {
	body := struct {
		Email         string   `json:"email"`
		Role          string   `json:"role"`
		GroupIDs      []string `json:"group_ids"`
		CreateAccount bool     `json:"create_account"`
		FirstName     string   `json:"first_name"`
		LastName      string   `json:"last_name"`
	}{Role: auth.Member, GroupIDs: []string{}}

	ctx := r.Context()
	tx, p, err := s.beginAuthorized(r, auth.OrgAdmin)
	if err != nil {
		return response{}, err
	}
	defer tx.Rollback()
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	email := strings.ToLower(strings.TrimSpace(body.Email))
	if !emailPattern.MatchString(email) || utf8.RuneCountInString(email) > 320 ||
		(body.Role != auth.Member && body.Role != auth.OrgAdmin) || body.GroupIDs == nil || len(body.GroupIDs) > 100 ||
		utf8.RuneCountInString(body.FirstName) > 100 || utf8.RuneCountInString(body.LastName) > 100 {
		return response{}, invalid("Invalid invitation email, role, group list or name")
	}
	if body.CreateAccount && s.config.Accounts == nil {
		return response{}, bad("Authentik account creation is unavailable. Invite an existing account instead.")
	}

	slices.Sort(body.GroupIDs)
	body.GroupIDs = slices.Compact(body.GroupIDs)
	groupIDs := pq.Array(body.GroupIDs)
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM groups WHERE organization_id=$1 AND id=ANY($2)",
		p.OrganizationID, groupIDs).Scan(&count); err != nil {
		return response{}, err
	}
	if count != len(body.GroupIDs) {
		return response{}, bad("Invitation contains unknown groups")
	}
	var inUse bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT FROM org_memberships m JOIN users u ON u.id=m.user_id
		WHERE m.organization_id=$1 AND lower(u.email)=$2) OR EXISTS (SELECT FROM invitations
		WHERE organization_id=$1 AND email=$2 AND status='pending')`, p.OrganizationID, email).Scan(&inUse)
	if err != nil {
		return response{}, err
	}
	if inUse {
		return response{}, bad("This email already belongs to an organization member or pending invitation")
	}

	var subject, setupLink string
	id := newID()
	committed := false
	// Only compensate accounts created by this request. Confirm the invitation
	// did not commit before deleting an account after an ambiguous SQL failure.
	defer func() {
		if !committed && subject != "" {
			tx.Rollback()
			s.cleanupInvitationAccount(ctx, id, subject)
		}
	}()
	if body.CreateAccount {
		existing, err := s.config.Accounts.existing(ctx, email)
		if err != nil {
			return response{}, s.accountError(err)
		}
		if !existing {
			name := strings.TrimSpace(strings.TrimSpace(body.FirstName) + " " + strings.TrimSpace(body.LastName))
			subject, err = s.config.Accounts.create(ctx, email, name)
			if err != nil {
				return response{}, s.accountError(err)
			}
			setupLink, err = s.config.Accounts.setupLink(ctx, subject)
			if err != nil {
				return response{}, s.accountError(err)
			}
		}
	}
	data, err := rowJSON(ctx, tx, `INSERT INTO invitations (id,organization_id,email,role,group_ids,invited_by,account_subject)
		VALUES ($1,$2,$3,$4,$5,$6,NULLIF($7,'')) RETURNING `+invitationJSON,
		id, p.OrganizationID, email, body.Role, groupIDs, p.UserID, subject)
	if err != nil {
		return response{}, err
	}
	if err := tx.Commit(); err != nil {
		return response{}, err
	}
	committed = true
	s.auditOrg(r, p.UserID, id)
	var result object
	if err := json.Unmarshal(data, &result); err != nil {
		return response{}, err
	}
	result["temporary_password"], result["account_setup_url"] = nil, nil
	if setupLink != "" {
		result["account_setup_url"] = setupLink
	}
	return created(result), nil
}

func (s *server) accountError(err error) error {
	s.log.Warn("Authentik invitation account operation failed", "error", err)
	return httpError{502, "Authentik account operation failed"}
}

func (s *server) cleanupInvitationAccount(request context.Context, id, subject string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(request), 6*time.Second)
	defer cancel()
	var exists bool
	err := s.db.QueryRowContext(ctx, "SELECT EXISTS (SELECT FROM invitations WHERE id=$1)", id).Scan(&exists)
	if err == nil && !exists {
		err = s.config.Accounts.call(ctx, http.MethodDelete, usersAPI+subject+"/", nil, nil)
	}
	if err != nil {
		s.log.Warn("Authentik invitation account cleanup failed", "account_id", subject, "error", err)
	}
}

func (s *server) revokeInvitation(r *http.Request) (response, error) {
	ctx, id := r.Context(), r.PathValue("invitation_id")
	tx, p, err := s.beginAuthorized(r, auth.OrgAdmin)
	if err != nil {
		return response{}, err
	}
	defer tx.Rollback()
	var status string
	var subject *string
	err = tx.QueryRowContext(ctx, "SELECT status,account_subject FROM invitations WHERE id=$1 AND organization_id=$2",
		id, p.OrganizationID).Scan(&status, &subject)
	if err != nil {
		return response{}, err
	}
	if status == "accepted" {
		return response{}, bad("This invitation was already accepted")
	}
	_, err = tx.ExecContext(ctx, "UPDATE invitations SET status='revoked',revoked_at=now() WHERE id=$1 AND status='pending'", id)
	if err != nil {
		return response{}, err
	}
	if err := tx.Commit(); err != nil {
		return response{}, err
	}
	s.auditOrg(r, p.UserID, id)
	if subject != nil && s.config.Accounts != nil {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if err := s.config.Accounts.setEnabled(ctx, *subject, false); err != nil {
			s.log.Warn("could not disable revoked invitation account", "invitation_id", id, "error", err)
		}
	}
	return noContent(), nil
}
