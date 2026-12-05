package calendar

import (
	"strings"

	"github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent"
	cal "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/calendar"
	pa "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/provideraccount"
	"github.com/fernet/fernet-go"
)

type accountPatch struct {
	Email          *string  `json:"account_email,omitempty"`
	AccessToken    *string  `json:"access_token,omitempty"`
	RefreshToken   *string  `json:"refresh_token,omitempty"`
	TokenExpiresAt *string  `json:"token_expires_at,omitempty"`
	Scopes         []string `json:"scopes,omitempty"`
	IsActive       *bool    `json:"is_active,omitempty"`
}

type accountCreate struct {
	Provider          string `json:"provider"`
	ProviderAccountID string `json:"provider_account_id"`
	accountPatch
}

type accountResponse struct {
	ID                string   `json:"id"`
	UserID            string   `json:"user_id"`
	Provider          string   `json:"provider"`
	ProviderAccountID string   `json:"provider_account_id"`
	Email             string   `json:"account_email"`
	TokenExpiresAt    *string  `json:"token_expires_at"`
	Scopes            []string `json:"scopes"`
	IsActive          bool     `json:"is_active"`
	LastError         *string  `json:"last_error"`
	CreatedAt         *string  `json:"created_at"`
	UpdatedAt         *string  `json:"updated_at"`
}

func accountView(a *ent.ProviderAccount) accountResponse {
	return accountResponse{
		ID: a.ID, UserID: a.UserID, Provider: a.Provider, ProviderAccountID: a.ProviderAccountID,
		Email: a.AccountEmail, TokenExpiresAt: timeValue(a.TokenExpiresAt), Scopes: a.Scopes,
		IsActive: a.IsActive, LastError: a.LastError, CreatedAt: timeValue(&a.CreatedAt), UpdatedAt: timeValue(&a.UpdatedAt),
	}
}

func (op operation) account(id string) (*ent.ProviderAccount, error) {
	row, err := op.db.ProviderAccount.Query().Where(pa.IDEQ(id), pa.UserIDEQ(op.userID)).Only(op.ctx)
	return find(row, err, "Provider account")
}

func (op operation) accounts() ([]*ent.ProviderAccount, error) {
	return op.db.ProviderAccount.Query().Where(pa.UserIDEQ(op.userID), pa.IsActive(true)).
		Order(pa.ByCreatedAt(), pa.ByID()).All(op.ctx)
}

func (op operation) encrypt(token *string) ([]byte, error) {
	if token == nil {
		return nil, nil
	}
	return fernet.EncryptAndSign([]byte(*token), op.key)
}

func (op operation) createAccount(input accountCreate) (*ent.ProviderAccount, error) {
	if input.Provider == "" || input.ProviderAccountID == "" || input.Email == nil || input.AccessToken == nil {
		return nil, invalid("provider, provider_account_id, account_email and access_token are required")
	}
	if input.Provider == "local" && strings.HasPrefix(input.ProviderAccountID, "local-") &&
		input.ProviderAccountID != "local-"+op.userID {
		return nil, invalid("The local account ID must belong to the current user")
	}
	access, err := op.encrypt(input.AccessToken)
	if err != nil {
		return nil, err
	}
	refresh, err := op.encrypt(input.RefreshToken)
	if err != nil {
		return nil, err
	}
	expires, err := optionalTime(input.TokenExpiresAt, "token_expires_at")
	if err != nil {
		return nil, err
	}
	return op.db.ProviderAccount.Create().SetUserID(op.userID).SetProvider(input.Provider).
		SetProviderAccountID(input.ProviderAccountID).SetAccountEmail(*input.Email).
		SetAccessTokenEncrypted(access).SetRefreshTokenEncrypted(refresh).SetNillableTokenExpiresAt(expires).
		SetScopes(input.Scopes).Save(op.ctx)
}

func (op operation) updateAccount(id string, input accountPatch) (*ent.ProviderAccount, error) {
	row, err := op.account(id)
	if err != nil {
		return nil, err
	}
	access, err := op.encrypt(input.AccessToken)
	if err != nil {
		return nil, err
	}
	refresh, err := op.encrypt(input.RefreshToken)
	if err != nil {
		return nil, err
	}
	expires, err := optionalTime(input.TokenExpiresAt, "token_expires_at")
	if err != nil {
		return nil, err
	}
	update := row.Update().SetNillableAccountEmail(input.Email).SetNillableTokenExpiresAt(expires).SetNillableIsActive(input.IsActive)
	if access != nil {
		update.SetAccessTokenEncrypted(access)
	}
	if refresh != nil {
		update.SetRefreshTokenEncrypted(refresh)
	}
	if input.Scopes != nil {
		update.SetScopes(input.Scopes)
	}
	return update.Save(op.ctx)
}

type calendarPatch struct {
	Name        *string `json:"name,omitempty"`
	Description *string `json:"description,omitempty"`
	Color       *string `json:"color,omitempty"`
	Timezone    *string `json:"timezone,omitempty"`
	IsVisible   *bool   `json:"is_visible,omitempty"`
}

type calendarCreate struct {
	AccountID string `json:"account_id"`
	IsPrimary bool   `json:"is_primary,omitempty"`
	calendarPatch
}

type calendarResponse struct {
	ID           string  `json:"id"`
	AccountID    string  `json:"account_id"`
	Name         string  `json:"name"`
	Description  *string `json:"description"`
	Color        *string `json:"color"`
	Timezone     string  `json:"timezone"`
	AccessRole   string  `json:"access_role"`
	IsPrimary    bool    `json:"is_primary"`
	IsVisible    bool    `json:"is_visible"`
	SyncStatus   string  `json:"sync_status"`
	LastSyncedAt *string `json:"last_synced_at"`
	CreatedAt    *string `json:"created_at"`
	UpdatedAt    *string `json:"updated_at"`
}

func calendarView(row *ent.Calendar) calendarResponse {
	return calendarResponse{
		ID: row.ID, AccountID: row.AccountID, Name: row.Name, Description: row.Description, Color: row.Color,
		Timezone: row.Timezone, AccessRole: row.AccessRole, IsPrimary: row.IsPrimary, IsVisible: row.IsVisible,
		SyncStatus: row.SyncStatus, LastSyncedAt: timeValue(row.LastSyncedAt),
		CreatedAt: timeValue(&row.CreatedAt), UpdatedAt: timeValue(&row.UpdatedAt),
	}
}

func (op operation) calendar(id string) (*ent.Calendar, error) {
	row, err := op.db.Calendar.Query().Where(cal.IDEQ(id), cal.HasAccountWith(pa.UserIDEQ(op.userID))).Only(op.ctx)
	return find(row, err, "Calendar")
}

func (op operation) calendars(accountID string) ([]*ent.Calendar, error) {
	query := op.db.Calendar.Query().Order(cal.ByCreatedAt(), cal.ByID())
	if accountID != "" {
		if _, err := op.account(accountID); err != nil {
			return nil, err
		}
		return query.Where(cal.AccountIDEQ(accountID)).All(op.ctx)
	}
	return query.Where(cal.HasAccountWith(pa.UserIDEQ(op.userID), pa.IsActive(true))).All(op.ctx)
}

func (input *calendarPatch) prepare() error {
	name, err := cleanField(input.Name, 255, "name")
	if err != nil {
		return err
	}
	description, err := cleanField(input.Description, 10_000, "description")
	if err != nil {
		return err
	}
	input.Name, input.Description = name, description
	if input.Timezone != nil {
		tz, err := zone(*input.Timezone, "UTC", "timezone")
		if err != nil {
			return err
		}
		input.Timezone = &tz
	}
	return nil
}

func (op operation) createCalendar(input calendarCreate) (*ent.Calendar, error) {
	if input.AccountID == "" {
		return nil, invalid("account_id is required")
	}
	if _, err := op.account(input.AccountID); err != nil {
		return nil, err
	}
	if err := input.prepare(); err != nil {
		return nil, err
	}
	if input.Name == nil {
		return nil, invalid("name is required")
	}
	return op.db.Calendar.Create().SetAccountID(input.AccountID).SetName(*input.Name).
		SetNillableDescription(input.Description).SetNillableColor(input.Color).SetNillableTimezone(input.Timezone).
		SetIsPrimary(input.IsPrimary).Save(op.ctx)
}

func (op operation) updateCalendar(id string, input calendarPatch) (*ent.Calendar, error) {
	row, err := op.calendar(id)
	if err != nil {
		return nil, err
	}
	if err := input.prepare(); err != nil {
		return nil, err
	}
	return row.Update().SetNillableName(input.Name).SetNillableDescription(input.Description).SetNillableColor(input.Color).
		SetNillableTimezone(input.Timezone).SetNillableIsVisible(input.IsVisible).Save(op.ctx)
}

func (op operation) setup(timezone string) ([]*ent.Calendar, error) {
	tz, err := zone(timezone, "UTC", "timezone")
	if err != nil {
		return nil, err
	}
	account, err := op.db.ProviderAccount.Query().Where(pa.UserIDEQ(op.userID), pa.ProviderEQ("local")).
		Order(ent.Desc(pa.FieldIsActive), pa.ByCreatedAt(), pa.ByID()).First(op.ctx)
	if ent.IsNotFound(err) {
		email := op.email
		if email == "" {
			email = "local@calendar"
		}
		token := "local-no-token"
		account, err = op.createAccount(accountCreate{Provider: "local", ProviderAccountID: "local-" + op.userID,
			accountPatch: accountPatch{Email: &email, AccessToken: &token}})
	}
	if err != nil {
		return nil, err
	}
	exists, err := account.QueryCalendars().Exist(op.ctx)
	if err != nil {
		return nil, err
	}
	if !exists {
		if err := op.db.Calendar.Create().SetAccountID(account.ID).SetName("Personal").
			SetColor("teal").SetTimezone(tz).SetIsPrimary(true).Exec(op.ctx); err != nil {
			return nil, err
		}
	}
	return op.calendars("")
}

func (op operation) targetCalendar(id, timezone string) (*ent.Calendar, error) {
	if id != "" {
		return op.calendar(id)
	}
	calendars, err := op.setup(timezone)
	if err != nil {
		return nil, err
	}
	for _, row := range calendars {
		if row.IsPrimary {
			return row, nil
		}
	}
	if len(calendars) == 0 {
		return nil, missing("Calendar")
	}
	return calendars[0], nil
}
