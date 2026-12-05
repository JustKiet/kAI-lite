package calendar

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/fernet/fernet-go"
	"github.com/google/uuid"
)

type testPrincipals struct{}

func (testPrincipals) BySubject(_ context.Context, id string) (auth.PrincipalRecord, error) {
	return auth.PrincipalRecord{UserID: id}, nil
}

func (testPrincipals) ByUserID(_ context.Context, id string) (auth.PrincipalRecord, error) {
	return auth.PrincipalRecord{UserID: id}, nil
}

func testIdentity(t *testing.T) auth.Authenticator {
	t.Helper()
	id, err := auth.NewServiceIdentity("calendar-test", strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	return auth.Authenticator{Identity: id, Resolver: testPrincipals{}}
}

func call(handler http.Handler, authn auth.Authenticator, user, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if user != "" {
		req.Header.Set(auth.IdentityHeader, authn.Identity.Mint(user))
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func readResponse[T any](t *testing.T, response *httptest.ResponseRecorder, status int) T {
	t.Helper()
	assertStatus(t, response, status)
	var value T
	if err := json.Unmarshal(response.Body.Bytes(), &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func assertStatus(t *testing.T, response *httptest.ResponseRecorder, status int) {
	t.Helper()
	if response.Code != status {
		t.Fatalf("got HTTP %d, want %d: %s", response.Code, status, response.Body)
	}
}

func TestCalendarAuthenticationAndPreflight(t *testing.T) {
	authn := testIdentity(t)
	gateway := testGatewayIdentity(t)
	handler := (&Service{}).Handler(authn, []string{"http://localhost:1420"}, gateway.Identity)
	assertStatus(t, call(handler, authn, "", "GET", "/health", ""), 200)
	assertStatus(t, call(handler, authn, "", "GET", "/calendar/calendars", ""), 401)
	assertStatus(t, call(handler, authn, "", "POST", "/mcp/calendar", ""), 404)
	assertStatus(t, call(handler, authn, "bob", "GET", "/internal/calendar/calendars", ""), 401)

	req := httptest.NewRequest("OPTIONS", "/calendar/events", nil)
	req.Header.Set("Origin", "http://localhost:1420")
	req.Header.Set("Access-Control-Request-Method", "POST")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	assertStatus(t, rec, 204)
	if rec.Header().Get("Access-Control-Allow-Origin") != "http://localhost:1420" {
		t.Fatal("missing desktop CORS header")
	}
}

func TestCalendarAgainstPostgres(t *testing.T) {
	dsn := os.Getenv("CALENDAR_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set CALENDAR_TEST_DATABASE_URL to run the PostgreSQL integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	database, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	schema := "calendar_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := database.ExecContext(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer database.ExecContext(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
	databaseURL, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	query := databaseURL.Query()
	query.Set("search_path", schema)
	databaseURL.RawQuery = query.Encode()
	var key fernet.Key
	if err := key.Generate(); err != nil {
		t.Fatal(err)
	}

	// Seed an existing account, calendar and event through the legacy columns.
	legacy, err := sql.Open("postgres", databaseURL.String())
	if err != nil {
		t.Fatal(err)
	}
	defer legacy.Close()
	if _, err := legacy.ExecContext(ctx, schemaSQL); err != nil {
		t.Fatal(err)
	}
	ciphertext, err := fernet.EncryptAndSign([]byte("legacy-token"), &key)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.ExecContext(ctx, `INSERT INTO provider_accounts
		(id, user_id, provider, provider_account_id, account_email, access_token_encrypted)
		VALUES ('old-account','legacy','local','local-legacy','legacy@example.com',$1)`, ciphertext); err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.ExecContext(ctx, `
		INSERT INTO calendars (id, account_id, name, is_primary, timezone)
		VALUES ('old-calendar','old-account','Personal',true,'Asia/Ho_Chi_Minh');
		INSERT INTO calendar_events (id, calendar_id, title, start_time, end_time, start_timezone, end_timezone)
		VALUES ('old-event','old-calendar','Migrated event','2026-12-01T10:00:00+07','2026-12-01T11:00:00+07',
			'Asia/Ho_Chi_Minh','Asia/Ho_Chi_Minh')`); err != nil {
		t.Fatal(err)
	}

	service, err := Open(ctx, databaseURL.String(), key.Encode(), slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	authn := testIdentity(t)
	gateway := testGatewayIdentity(t)
	handler := service.Handler(authn, nil, gateway.Identity)
	get := func(user, path string) *httptest.ResponseRecorder {
		return call(handler, authn, user, "GET", path, "")
	}
	post := func(user, path, body string) *httptest.ResponseRecorder {
		return call(handler, authn, user, "POST", path, body)
	}
	migrated := readResponse[eventResponse](t, get("legacy", "/calendar/events/old-event"), 200)
	if migrated.Start != "2026-12-01T10:00:00+07:00" || migrated.Title != "Migrated event" {
		t.Fatalf("unexpected legacy event %+v", migrated)
	}
	assertStatus(t, get("alice", "/calendar/events/old-event"), 404)
	update := call(handler, authn, "legacy", "PATCH", "/calendar/accounts/old-account", `{"access_token":"rotated"}`)
	assertStatus(t, update, 200)
	if bytes.Contains(update.Body.Bytes(), []byte("token_encrypted")) || bytes.Contains(update.Body.Bytes(), []byte("rotated")) {
		t.Fatal("account response exposed a token")
	}
	if err := legacy.QueryRowContext(ctx, "SELECT access_token_encrypted FROM provider_accounts WHERE id = 'old-account'").Scan(&ciphertext); err != nil {
		t.Fatal(err)
	}
	if value := fernet.VerifyAndDecrypt(ciphertext, 0, []*fernet.Key{&key}); string(value) != "rotated" {
		t.Fatal("rotated token did not decrypt with the existing Fernet key")
	}

	var parallel sync.WaitGroup
	for range 6 {
		parallel.Go(func() {
			rec := post("alice", "/calendar/setup", `{"timezone":"Europe/Berlin"}`)
			if rec.Code != http.StatusOK {
				t.Errorf("setup returned %d: %s", rec.Code, rec.Body)
			}
		})
	}
	parallel.Wait()
	calendars := readResponse[calendarList](t, post("alice", "/calendar/setup", `{"timezone":"Asia/Tokyo"}`), 200).Calendars
	if len(calendars) != 1 || !calendars[0].IsPrimary || calendars[0].Timezone != "Europe/Berlin" {
		t.Fatalf("setup did not preserve one primary calendar: %+v", calendars)
	}
	id := calendars[0].ID
	bob := readResponse[calendarList](t, post("bob", "/calendar/setup", ""), 200).Calendars[0]
	create := func(user, calendar, title, tail string) *httptest.ResponseRecorder {
		return post(user, "/calendar/events", fmt.Sprintf(
			`{"calendar_id":%q,"title":%q,"start_time":"2026-03-23T09:00:00+01:00","end_time":"2026-03-23T09:30:00+01:00"%s}`,
			calendar, title, tail))
	}
	assertStatus(t, create("bob", id, "Unauthorized", ""), 404)
	assertStatus(t, create("alice", id, "Rollback", `,"attendees":[{"email":"same@example.com"},{"email":"same@example.com"}]`), 409)
	if result := readResponse[eventList[eventResponse]](t, get("alice", "/calendar/events?calendar_id="+id), 200); result.Total != 0 {
		t.Fatal("event persisted after attendee insert failed")
	}

	master := readResponse[eventResponse](t, create("alice", id, "Weekly", `,"recurrence_rule":"FREQ=WEEKLY;BYDAY=MO;COUNT=5","attendees":[{"email":"alice@example.com"}]`), 201)
	bobEvent := readResponse[eventResponse](t, create("bob", bob.ID, "Private", `,"attendees":[{"email":"bob@example.com"}]`), 201)
	assertStatus(t, call(handler, authn, "alice", "PATCH", "/calendar/events/"+master.ID+"/attendees/"+bobEvent.Attendees[0].ID, `{"response_status":"accepted"}`), 404)
	series := "/calendar/events/" + master.ID
	unified := func() []occurrenceView {
		return readResponse[eventList[occurrenceView]](t,
			get("alice", "/calendar/events/unified?start_after=2026-03-20T00:00:00Z&end_before=2026-05-01T00:00:00Z"), 200).Events
	}
	rows := unified()
	if len(rows) != 5 || rows[0].Start != "2026-03-23T09:00:00+01:00" || rows[1].Start != "2026-03-30T09:00:00+02:00" {
		t.Fatalf("recurrence did not stay at 09:00 through DST: %+v", rows)
	}
	assertStatus(t, post("alice", series+"/cancel-instance", `{"original_start":"2026-03-31T09:00:00+02:00"}`), 400)
	move := `{"original_start":"2026-03-30T09:00:00+02:00","start_time":"2026-03-30T12:00:00+02:00","title":"Override"}`
	modified := readResponse[eventResponse](t, post("alice", series+"/modify-instance", move), 201)
	if modified.End != "2026-03-30T12:30:00+02:00" {
		t.Fatalf("moving one occurrence changed its duration: %s", modified.End)
	}
	cancelBody := `{"original_start":"2026-03-30T09:00:00+02:00"}`
	assertStatus(t, post("alice", series+"/cancel-instance", cancelBody), 204)
	assertStatus(t, post("alice", series+"/cancel-instance", cancelBody), 204)
	if len(unified()) != 4 {
		t.Fatal("cancelled override still visible")
	}
	if restored := readResponse[eventResponse](t, post("alice", series+"/modify-instance", move), 201); restored.ID != modified.ID {
		t.Fatal("editing a cancelled override created a duplicate")
	}

	override := readResponse[eventResponse](t, post("alice", series+"/modify-instance",
		`{"original_start":"2026-04-20T09:00:00+02:00","title":"Final occurrence"}`), 201)
	assertStatus(t, post("alice", series+"/cancel-instance", `{"original_start":"2026-04-13T09:00:00+02:00"}`), 204)
	assertStatus(t, post("alice", series+"/split-series", `{"split_at":"2026-04-06T09:00:00+02:00","new_rrule":"FREQ=BOGUS"}`), 400)
	if len(unified()) != 4 {
		t.Fatal("invalid split changed the original series")
	}
	split := readResponse[eventResponse](t, post("alice", series+"/split-series", `{"split_at":"2026-04-06T09:00:00+02:00","title":"New series"}`), 201)
	rows = unified()
	if !strings.Contains(choose(split.Rule, ""), "COUNT=3") || len(rows) != 4 ||
		rows[3].EventID != override.ID || choose(rows[3].MasterID, "") != split.ID {
		t.Fatalf("split lost the series bound, cancellation or override: %+v %+v", split, rows)
	}
	assertStatus(t, post("alice", "/calendar/events/"+split.ID+"/delete-this-and-following", `{"split_at":"2026-04-13T09:00:00+02:00"}`), 204)
	assertStatus(t, post("alice", "/calendar/events/"+split.ID+"/modify-instance",
		`{"original_start":"2026-04-20T09:00:00+02:00","title":"Removed occurrence"}`), 400)
	assertStatus(t, call(handler, authn, "alice", "DELETE", series, ""), 204)
	if rows := unified(); len(rows) != 1 || rows[0].EventID != split.ID {
		t.Fatalf("series truncation and deletion left unexpected events: %+v", rows)
	}

	checkGatewayHTTP(t, handler, gateway)
}

func testGatewayIdentity(t *testing.T) auth.Authenticator {
	t.Helper()
	signer, err := auth.NewServiceIdentity("svc-mcp-gateway", strings.Repeat("g", 32))
	if err != nil {
		t.Fatal(err)
	}
	return auth.Authenticator{Identity: signer}
}

func checkGatewayHTTP(t *testing.T, handler http.Handler, gateway auth.Authenticator) {
	t.Helper()
	const prefix = "/internal/calendar"
	args := `{"title":"Gateway event","start_time":"2026-12-01T09:00:00+07:00",
        "end_time":"2026-12-01T10:00:00+07:00","timezone":"Asia/Ho_Chi_Minh","frequency":"DAILY","count":2}`
	created := readResponse[eventResponse](t, call(handler, gateway, "gateway-user", "POST", prefix+"/events/recurring", args), 201)
	if created.Start != "2026-12-01T09:00:00+07:00" {
		t.Fatalf("unexpected start: %s", created.Start)
	}
	window := prefix + "/events/unified?start_after=2026-12-01T00:00:00Z&end_before=2026-12-03T00:00:00Z"
	listed := readResponse[eventList[occurrenceView]](t, call(handler, gateway, "gateway-user", "GET", window, ""), 200)
	if listed.Total != 2 {
		t.Fatalf("got %d occurrences, want 2", listed.Total)
	}
	legacy := readResponse[eventResponse](t, call(handler, gateway, "legacy", "GET", prefix+"/events/old-event", ""), 200)
	if legacy.Title != "Migrated event" {
		t.Fatalf("unexpected legacy event: %s", legacy.Title)
	}
	assertStatus(t, call(handler, gateway, "bob", "GET", prefix+"/events/"+created.ID, ""), 404)
	removed := readResponse[eventMutation](t, call(handler, gateway, "gateway-user", "POST", prefix+"/events/"+created.ID+"/remove", "{}"), 200)
	if removed.EventID != created.ID || removed.CalendarID != created.CalendarID {
		t.Fatalf("unexpected deletion receipt: %+v", removed)
	}
}
