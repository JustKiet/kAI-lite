package identity

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"regexp"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	orm "github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent"
	prefrow "github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/preferences"
	"github.com/JustKiet/kai-desktop/services/svc-identity/internal/ent/usersettings"
)

type optional[T any] struct {
	Sent  bool
	Value *T
}

func (o *optional[T]) UnmarshalJSON(data []byte) error {
	o.Sent = true
	return json.Unmarshal(data, &o.Value)
}

func (o optional[T]) apply(existing **T) {
	if o.Sent {
		*existing = o.Value
	}
}

type settings struct {
	Locale    *string `json:"locale"`
	WeekStart *int32  `json:"week_start"`
	HourCycle *string `json:"hour_cycle"`
}

var localePattern = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$`)

func getSettings(ctx context.Context, q queries, userID string) (settings, error) {
	row, err := q.ent.UserSettings.Get(ctx, userID)
	if orm.IsNotFound(err) {
		return settings{}, nil
	}
	if err != nil {
		return settings{}, err
	}
	return settings{row.Locale, row.WeekStart, row.HourCycle}, nil
}

func setOrClear[T, B any](value *T, set func(T) B, clear func() B) {
	if value == nil {
		clear()
	} else {
		set(*value)
	}
}

func (s *server) settings(r *http.Request, q queries, p auth.Principal) (response, error) {
	data, err := getSettings(r.Context(), q, p.UserID)
	return ok(data), err
}

func (s *server) updateSettings(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct {
		Locale    optional[string] `json:"locale"`
		WeekStart optional[int32]  `json:"week_start"`
		HourCycle optional[string] `json:"hour_cycle"`
	}
	if err := decode(r, &body, true); err != nil {
		return response{}, err
	}
	if value := body.Locale.Value; value != nil && !localePattern.MatchString(*value) {
		return response{}, invalid("locale must be a BCP 47 language tag")
	}
	if value := body.WeekStart.Value; value != nil && (*value < 1 || *value > 7) {
		return response{}, invalid("week_start must be between 1 and 7")
	}
	if value := body.HourCycle.Value; value != nil && *value != "h12" && *value != "h23" {
		return response{}, invalid("hour_cycle must be h12 or h23")
	}
	data, err := getSettings(r.Context(), q, p.UserID)
	if err != nil {
		return response{}, err
	}
	body.Locale.apply(&data.Locale)
	body.WeekStart.apply(&data.WeekStart)
	body.HourCycle.apply(&data.HourCycle)
	err = q.ent.UserSettings.Create().
		SetID(p.UserID).
		SetNillableLocale(data.Locale).
		SetNillableWeekStart(data.WeekStart).
		SetNillableHourCycle(data.HourCycle).
		OnConflictColumns(usersettings.FieldID).
		Update(func(upsert *orm.UserSettingsUpsert) {
			setOrClear(data.Locale, upsert.SetLocale, upsert.ClearLocale)
			setOrClear(data.WeekStart, upsert.SetWeekStart, upsert.ClearWeekStart)
			setOrClear(data.HourCycle, upsert.SetHourCycle, upsert.ClearHourCycle)
		}).
		Exec(r.Context())
	return ok(data), err
}

type location struct {
	Timezone         *string `json:"timezone"`
	UTCOffsetMinutes *int    `json:"utc_offset_minutes"`
	Country          *string `json:"country"`
	Region           *string `json:"region"`
	City             *string `json:"city"`
}

type locationUpdate struct {
	Timezone optional[string] `json:"timezone"`
	Country  optional[string] `json:"country"`
	Region   optional[string] `json:"region"`
	City     optional[string] `json:"city"`
}

type preferences struct {
	location
	ConsentVersion        *string         `json:"consent_version"`
	ConsentGrantedAt      *time.Time      `json:"consent_granted_at"`
	ConsentCategories     map[string]bool `json:"consent_categories"`
	DataSource            *string         `json:"data_source"`
	CurrentConsentVersion string          `json:"current_consent_version"`
}

var placePattern = regexp.MustCompile(`^[\p{L}\p{N}_ .,'/()\-]{1,100}$`)
var countryPattern = regexp.MustCompile(`^[A-Z]{2}$`)

func (update locationUpdate) apply(existing *location) error {
	if tz := update.Timezone.Value; tz != nil {
		if _, err := time.LoadLocation(*tz); err != nil || *tz == "Local" || *tz == "" || len(*tz) > 64 {
			return invalid("timezone must be a valid IANA timezone")
		}
	}
	if country := update.Country.Value; country != nil {
		code := strings.ToUpper(*country)
		if !countryPattern.MatchString(code) {
			return invalid("country must be an ISO-3166-1 alpha-2 code")
		}
		*country = code
	}
	for _, place := range []*string{update.Region.Value, update.City.Value} {
		if place != nil && !placePattern.MatchString(*place) {
			return invalid("region and city must be valid place names of at most 100 characters")
		}
	}
	update.Timezone.apply(&existing.Timezone)
	update.Country.apply(&existing.Country)
	update.Region.apply(&existing.Region)
	update.City.apply(&existing.City)
	return nil
}

func (value *location) filter(categories map[string]bool) {
	value.UTCOffsetMinutes = nil
	if !categories["timezone"] {
		value.Timezone = nil
	}
	if tz := value.Timezone; tz != nil {
		if zone, err := time.LoadLocation(*tz); err == nil {
			_, seconds := time.Now().In(zone).Zone()
			offset := seconds / 60
			value.UTCOffsetMinutes = &offset
		}
	}
	if !categories["location"] {
		value.Country, value.Region, value.City = nil, nil, nil
	}
}

func (s *server) getPreferences(ctx context.Context, q queries, userID string) (preferences, error) {
	data := preferences{CurrentConsentVersion: s.config.ConsentVersion, ConsentCategories: map[string]bool{}}
	row, err := q.ent.Preferences.Get(ctx, userID)
	if orm.IsNotFound(err) {
		return data, nil
	}
	if err != nil {
		return data, err
	}
	data.Timezone, data.Country, data.Region, data.City = row.Timezone, row.Country, row.Region, row.City
	data.ConsentVersion, data.ConsentGrantedAt = &row.ConsentVersion, &row.ConsentGrantedAt
	data.ConsentCategories, data.DataSource = row.ConsentCategories, &row.DataSource
	data.location.filter(data.ConsentCategories)
	return data, nil
}

func (s *server) preferences(r *http.Request, q queries, p auth.Principal) (response, error) {
	data, err := s.getPreferences(r.Context(), q, p.UserID)
	return ok(data), err
}

func (s *server) userContext(r *http.Request) (response, error) {
	// A single read snapshot keeps a concurrent deactivation, membership
	// change or consent change from producing a mixed context.
	ctx := r.Context()
	tx, err := s.begin(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return response{}, err
	}
	defer tx.Rollback()
	p, err := (principalResolver{tx}).ByUserID(ctx, r.PathValue("user_id"))
	if err != nil {
		return response{}, err
	}
	data, err := s.getPreferences(ctx, tx.queries, p.UserID)
	if err != nil {
		return response{}, err
	}
	return ok(struct {
		location
		UserID         string   `json:"user_id"`
		OrganizationID *string  `json:"organization_id"`
		GroupIDs       []string `json:"group_ids"`
	}{data.location, p.UserID, p.OrganizationID, p.GroupIDs()}), tx.Commit()
}

func (s *server) grantConsent(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body struct {
		locationUpdate
		Version    string `json:"version"`
		DataSource string `json:"data_source"`
		Categories *struct {
			Timezone bool `json:"timezone"`
			Location bool `json:"location"`
		} `json:"categories"`
	}
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	if body.Version == "" || len(body.Version) > 16 || body.Categories == nil ||
		(body.DataSource != "manual" && body.DataSource != "browser") {
		return response{}, invalid("version, categories, and a valid data_source are required")
	}
	if body.Version != s.config.ConsentVersion {
		return response{}, bad("Stale consent version")
	}
	var values location
	if err := body.apply(&values); err != nil {
		return response{}, err
	}
	categories := map[string]bool{"timezone": body.Categories.Timezone, "location": body.Categories.Location}
	values.filter(categories)
	err := q.ent.Preferences.Create().
		SetID(p.UserID).
		SetNillableTimezone(values.Timezone).
		SetNillableCountry(values.Country).
		SetNillableRegion(values.Region).
		SetNillableCity(values.City).
		SetConsentVersion(body.Version).
		SetConsentCategories(categories).
		SetDataSource(body.DataSource).
		OnConflictColumns(prefrow.FieldID).
		UpdateNewValues().
		Update(func(upsert *orm.PreferencesUpsert) {
			setOrClear(values.Timezone, upsert.SetTimezone, upsert.ClearTimezone)
			setOrClear(values.Country, upsert.SetCountry, upsert.ClearCountry)
			setOrClear(values.Region, upsert.SetRegion, upsert.ClearRegion)
			setOrClear(values.City, upsert.SetCity, upsert.ClearCity)
		}).
		Exec(r.Context())
	if err != nil {
		return response{}, err
	}
	if err := s.logConsent(r, q, p.UserID, "grant", body.Version, categories); err != nil {
		return response{}, err
	}
	return s.preferences(r, q, p)
}

func (s *server) updatePreferences(r *http.Request, q queries, p auth.Principal) (response, error) {
	var body locationUpdate
	if err := decode(r, &body, false); err != nil {
		return response{}, err
	}
	data, err := s.getPreferences(r.Context(), q, p.UserID)
	if err != nil {
		return response{}, err
	}
	if data.ConsentVersion == nil {
		return response{}, httpError{409, "Consent must be granted via POST /users/me/consent first"}
	}
	if err := body.apply(&data.location); err != nil {
		return response{}, err
	}
	data.location.filter(data.ConsentCategories)
	update := q.ent.Preferences.UpdateOneID(p.UserID)
	setOrClear(data.Timezone, update.SetTimezone, update.ClearTimezone)
	setOrClear(data.Country, update.SetCountry, update.ClearCountry)
	setOrClear(data.Region, update.SetRegion, update.ClearRegion)
	setOrClear(data.City, update.SetCity, update.ClearCity)
	err = update.Exec(r.Context())
	return ok(data), err
}

func (s *server) revokePreferences(r *http.Request, q queries, p auth.Principal) (response, error) {
	if err := q.ent.Preferences.DeleteOneID(p.UserID).Exec(r.Context()); err != nil && !orm.IsNotFound(err) {
		return response{}, err
	}
	return noContent(), s.logConsent(r, q, p.UserID, "revoke", s.config.ConsentVersion, map[string]bool{})
}

func (s *server) logConsent(r *http.Request, q queries, userID, action, version string, categories map[string]bool) error {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	var ipHash *string
	if host != "" && s.config.AuditKey != "" {
		mac := hmac.New(sha256.New, []byte(s.config.AuditKey))
		mac.Write([]byte("identity-consent-v1:" + host))
		digest := hex.EncodeToString(mac.Sum(nil))
		ipHash = &digest
	}
	agent := []rune(r.UserAgent())
	if len(agent) > 500 {
		agent = agent[:500]
	}
	create := q.ent.ConsentLog.Create().
		SetUserID(userID).
		SetAction(action).
		SetVersion(version).
		SetCategories(categories).
		SetNillableIPHash(ipHash)
	if len(agent) > 0 {
		create.SetUserAgent(string(agent))
	}
	return create.Exec(r.Context())
}
