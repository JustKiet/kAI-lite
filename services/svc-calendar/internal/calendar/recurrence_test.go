package calendar

import (
	"testing"
	"time"
)

func TestRuleRejectsUnreachableClockFilters(t *testing.T) {
	start := time.Date(2026, time.December, 7, 9, 0, 0, 0, time.UTC)
	if _, err := snapStart(t.Context(), "FREQ=HOURLY;INTERVAL=2;BYHOUR=10", start, "UTC"); err == nil {
		t.Fatal("accepted a rule that can only reach odd-numbered hours")
	}
	first, err := snapStart(t.Context(), "FREQ=HOURLY;INTERVAL=2;BYHOUR=11", start, "UTC")
	if err != nil || !first.Equal(start.Add(2*time.Hour)) {
		t.Fatalf("got %v, %v, want 11:00 UTC", first, err)
	}
}

func TestRuleSnapsToLocalWeekday(t *testing.T) {
	start, err := time.Parse(time.RFC3339, "2026-09-28T20:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	first, err := snapStart(t.Context(), "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2", start, "Asia/Ho_Chi_Minh")
	if err != nil || first.Format(isoFormat) != "2026-09-30T03:00:00+07:00" {
		t.Fatalf("got %v, %v, want Wednesday 03:00 local time", first, err)
	}
}
