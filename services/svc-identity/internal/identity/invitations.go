package identity

import (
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
	return ok(object{"invitations": data, "account_creation": false}), nil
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
	if body.CreateAccount {
		if s.config.Sessions != nil {
			return response{}, bad("Invite the Google account email with create_account set to false.")
		}
		return response{}, bad("Create the sign-in account in Authelia, then invite its email address.")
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

	id := newID()
	row, err := q.ent.Invitation.Create().
		SetID(id).
		SetOrganizationID(*p.OrganizationID).
		SetEmail(email).
		SetRole(body.Role).
		SetGroupIds(pq.StringArray(body.GroupIDs)).
		SetInvitedBy(p.UserID).
		Save(ctx)
	if err != nil {
		return response{}, err
	}
	if err := tx.Commit(); err != nil {
		return response{}, err
	}
	s.auditOrg(r, p.UserID, id)
	result := invitationBody(row)
	result["temporary_password"], result["account_setup_url"] = nil, nil
	return created(result), nil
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
	return noContent(), nil
}
