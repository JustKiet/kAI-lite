package identity

import (
	"context"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	entsql "entgo.io/ent/dialect/sql"
	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	orm "github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/group"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/invitation"
	"github.com/lib/pq"
)

func invitationBody(row *orm.Invitation) object {
	return object{
		"id": row.ID, "email": row.Email, "role": row.Role, "group_ids": row.GroupIds,
		"status": row.Status, "invited_by": row.InvitedBy, "account_created": row.AccountSubject != nil,
		"created_at": row.CreatedAt, "accepted_at": row.AcceptedAt,
	}
}

func (s *server) invitations(r *http.Request, q queries, p auth.Principal) (response, error) {
	closed, err := boolQuery(r, "include_closed")
	if err != nil {
		return response{}, err
	}
	query := q.ent.Invitation.Query().Where(invitation.OrganizationIDEQ(*p.OrganizationID))
	if !closed {
		query.Where(invitation.StatusEQ("pending"))
	}
	rows, err := query.Order(invitation.ByCreatedAt(entsql.OrderDesc()), invitation.ByID()).All(r.Context())
	if err != nil {
		return response{}, err
	}
	data := make([]object, 0, len(rows))
	for _, row := range rows {
		data = append(data, invitationBody(row))
	}
	return ok(object{"invitations": data, "account_creation": s.config.Accounts != nil}), nil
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
	q := tx.queries
	count, err := q.ent.Group.Query().Where(group.OrganizationIDEQ(*p.OrganizationID), group.IDIn(body.GroupIDs...)).Count(ctx)
	if err != nil {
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
	create := q.ent.Invitation.Create().
		SetID(id).
		SetOrganizationID(*p.OrganizationID).
		SetEmail(email).
		SetRole(body.Role).
		SetGroupIds(pq.StringArray(body.GroupIDs)).
		SetInvitedBy(p.UserID)
	if subject != "" {
		create.SetAccountSubject(subject)
	}
	row, err := create.Save(ctx)
	if err != nil {
		return response{}, err
	}
	if err := tx.Commit(); err != nil {
		return response{}, err
	}
	committed = true
	s.auditOrg(r, p.UserID, id)
	result := invitationBody(row)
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
	exists, err := s.read.ent.Invitation.Query().Where(invitation.IDEQ(id)).Exist(ctx)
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
	q := tx.queries
	row, err := q.ent.Invitation.Query().Where(invitation.IDEQ(id), invitation.OrganizationIDEQ(*p.OrganizationID)).Only(ctx)
	if err != nil {
		return response{}, err
	}
	if row.Status == "accepted" {
		return response{}, bad("This invitation was already accepted")
	}
	if row.Status == "pending" {
		if err := q.ent.Invitation.UpdateOneID(id).SetStatus("revoked").SetRevokedAt(time.Now()).Exec(ctx); err != nil {
			return response{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return response{}, err
	}
	s.auditOrg(r, p.UserID, id)
	if subject := row.AccountSubject; subject != nil && s.config.Accounts != nil {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if err := s.config.Accounts.setEnabled(ctx, *subject, false); err != nil {
			s.log.Warn("could not disable revoked invitation account", "invitation_id", id, "error", err)
		}
	}
	return noContent(), nil
}
