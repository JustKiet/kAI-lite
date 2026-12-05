package calendar

import (
	"strings"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent"
	cal "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/calendar"
	ev "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/calendarevent"
	pa "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/provideraccount"
)

type conference struct {
	Provider *string `json:"provider"`
	JoinURL  *string `json:"join_url"`
	ID       *string `json:"conference_id"`
	Passcode *string `json:"passcode"`
}

type eventTiming struct {
	Title         *string `json:"title,omitempty"`
	Description   *string `json:"description,omitempty"`
	Location      *string `json:"location,omitempty"`
	Start         *string `json:"start_time,omitempty"`
	End           *string `json:"end_time,omitempty"`
	StartTimezone *string `json:"start_timezone,omitempty"`
	EndTimezone   *string `json:"end_timezone,omitempty"`
}

type eventPatch struct {
	eventTiming
	Status         *string     `json:"status,omitempty"`
	IsAllDay       *bool       `json:"is_all_day,omitempty"`
	OrganizerEmail *string     `json:"organizer_email,omitempty"`
	OrganizerName  *string     `json:"organizer_name,omitempty"`
	Color          *string     `json:"color,omitempty"`
	Conference     *conference `json:"conference,omitempty"`
	Rule           *string     `json:"recurrence_rule,omitempty"`
}

type eventCreate struct {
	CalendarID string           `json:"calendar_id"`
	Attendees  []attendeeCreate `json:"attendees,omitempty"`
	eventPatch
}

type eventFields struct {
	CalendarID       string      `json:"calendar_id"`
	Title            string      `json:"title"`
	Description      *string     `json:"description"`
	Location         *string     `json:"location"`
	Status           string      `json:"status"`
	Start            string      `json:"start_time"`
	End              string      `json:"end_time"`
	StartTimezone    string      `json:"start_timezone"`
	EndTimezone      string      `json:"end_timezone"`
	IsAllDay         bool        `json:"is_all_day"`
	OrganizerEmail   *string     `json:"organizer_email"`
	Color            *string     `json:"color"`
	Conference       *conference `json:"conference"`
	MasterID         *string     `json:"recurrence_master_id"`
	IsCorrupted      bool        `json:"is_corrupted"`
	CorruptionReason *string     `json:"corruption_reason"`
}

type eventResponse struct {
	eventFields
	ID            string             `json:"id"`
	OrganizerName *string            `json:"organizer_name"`
	Rule          *string            `json:"recurrence_rule"`
	IsDeleted     bool               `json:"is_deleted"`
	Attendees     []attendeeResponse `json:"attendees"`
	CreatedAt     *string            `json:"created_at"`
	UpdatedAt     *string            `json:"updated_at"`
}

func (v *eventFields) corrupt(reason string) {
	if v.CorruptionReason != nil {
		reason = *v.CorruptionReason + "|" + reason
	}
	v.IsCorrupted = true
	v.CorruptionReason = &reason
}

func (v *eventFields) text(value *string, max int, field string) *string {
	if value == nil {
		return nil
	}
	cleaned := cleanText(*value, max)
	if cleaned != "" {
		return &cleaned
	}
	if *value != "" {
		v.corrupt("invalid_" + field)
	}
	return nil
}

func (v *eventFields) date(value time.Time, timezone, name string) (string, string) {
	loc, err := readZone(timezone)
	if err != nil {
		v.corrupt("invalid:" + timezone)
		loc, timezone = time.UTC, "UTC"
	}
	if timezone == "" {
		timezone = "UTC"
	}
	if value.Year() < 1 || value.Year() > 9999 {
		v.corrupt("invalid_" + name)
		value = time.Unix(0, 0)
	}
	return value.In(loc).Format(isoFormat), timezone
}

func eventView(row *ent.CalendarEvent) eventResponse {
	result := eventResponse{
		ID: row.ID, Rule: row.RecurrenceRule, IsDeleted: row.IsDeleted,
		CreatedAt: timeValue(&row.CreatedAt), UpdatedAt: timeValue(&row.UpdatedAt),
		eventFields: eventFields{
			CalendarID: row.CalendarID, Status: row.Status, IsAllDay: row.IsAllDay,
			OrganizerEmail: row.OrganizerEmail, Color: row.Color, MasterID: row.RecurrenceMasterID,
		},
	}
	if row.Title == "" {
		result.corrupt("empty_title")
	}
	result.Title = choose(result.text(&row.Title, 500, "title"), "(corrupted event)")
	result.Description = result.text(row.Description, 10_000, "description")
	result.Location = result.text(row.Location, 1_000, "location")
	result.OrganizerName = result.text(row.OrganizerName, 255, "organizer_name")
	result.Start, result.StartTimezone = result.date(row.StartTime, row.StartTimezone, "start_time")
	result.End, result.EndTimezone = result.date(row.EndTime, row.EndTimezone, "end_time")
	if choose(row.ConferenceProvider, "") != "" || choose(row.ConferenceJoinURL, "") != "" {
		result.Conference = &conference{row.ConferenceProvider, row.ConferenceJoinURL, row.ConferenceID, row.ConferencePasscode}
	}
	if row.Edges.Attendees != nil {
		result.Attendees = records(row.Edges.Attendees, attendeeView)
	}
	return result
}

func (op operation) eventQuery() *ent.CalendarEventQuery {
	return op.db.CalendarEvent.Query().Where(ev.IsDeleted(false),
		ev.HasCalendarWith(cal.HasAccountWith(pa.UserIDEQ(op.userID))))
}

func (op operation) event(id string, attendees bool) (*ent.CalendarEvent, error) {
	query := op.eventQuery().Where(ev.IDEQ(id))
	if attendees {
		query.WithAttendees()
	}
	row, err := query.Only(op.ctx)
	return find(row, err, "Event")
}

type timeWindow struct {
	start, end *time.Time
}

func parseWindow(start, end *string) (timeWindow, error) {
	from, err := optionalTime(start, "start_after")
	if err != nil {
		return timeWindow{}, err
	}
	to, err := optionalTime(end, "end_before")
	if err != nil {
		return timeWindow{}, err
	}
	if from != nil && to != nil && to.Before(*from) {
		return timeWindow{}, invalid("end_before must be on or after start_after")
	}
	return timeWindow{start: from, end: to}, nil
}

func (op operation) events(calendarID string, window timeWindow) ([]*ent.CalendarEvent, error) {
	if _, err := op.calendar(calendarID); err != nil {
		return nil, err
	}
	query := op.db.CalendarEvent.Query().Where(ev.CalendarIDEQ(calendarID), ev.IsDeleted(false))
	if window.start != nil {
		query.Where(ev.EndTimeGT(*window.start))
	}
	if window.end != nil {
		query.Where(ev.StartTimeLT(*window.end))
	}
	return query.Order(ev.ByStartTime(), ev.ByID()).All(op.ctx)
}

func (op operation) createEvent(input eventCreate) (*ent.CalendarEvent, error) {
	if input.CalendarID == "" || input.Title == nil || input.Start == nil || input.End == nil {
		return nil, invalid("calendar_id, title, start_time and end_time are required")
	}
	calendar, err := op.calendar(input.CalendarID)
	if err != nil {
		return nil, err
	}
	create := op.db.CalendarEvent.Create().SetCalendarID(calendar.ID)
	defaults := ent.CalendarEvent{StartTimezone: calendar.Timezone, EndTimezone: calendar.Timezone}
	if err := op.applyEvent(create.Mutation(), defaults, input.eventPatch, true); err != nil {
		return nil, err
	}
	event, err := create.Save(op.ctx)
	if err != nil {
		return nil, err
	}
	event.Edges.Attendees, err = op.insertAttendees(event.ID, input.Attendees)
	return event, err
}

func (op operation) updateEvent(id string, patch eventPatch) (*ent.CalendarEvent, error) {
	event, err := op.event(id, false)
	if err != nil {
		return nil, err
	}
	update := event.Update()
	if err := op.applyEvent(update.Mutation(), *event, patch, false); err != nil {
		return nil, err
	}
	return update.Save(op.ctx)
}

func (op operation) applyEvent(m *ent.CalendarEventMutation, current ent.CalendarEvent, patch eventPatch, creating bool) error {
	for _, field := range []struct {
		value *string
		max   int
		name  string
		set   func(string)
	}{
		{patch.Title, 500, "title", m.SetTitle},
		{patch.Description, 10_000, "description", m.SetDescription},
		{patch.Location, 1_000, "location", m.SetLocation},
		{patch.OrganizerName, 255, "organizer_name", m.SetOrganizerName},
	} {
		cleaned, err := cleanField(field.value, field.max, field.name)
		if err != nil {
			return err
		}
		if cleaned != nil {
			field.set(*cleaned)
		} else if creating && field.name == "title" && current.Title == "" {
			return invalid("title is required")
		}
	}
	start, err := optionalTime(patch.Start, "start_time")
	if err != nil {
		return err
	}
	end, err := optionalTime(patch.End, "end_time")
	if err != nil {
		return err
	}
	startTZ, err := zone(choose(patch.StartTimezone, ""), current.StartTimezone, "start_timezone")
	if err != nil {
		return err
	}
	endTZ, err := zone(choose(patch.EndTimezone, ""), current.EndTimezone, "end_timezone")
	if err != nil {
		return err
	}
	first, last := choose(start, current.StartTime), choose(end, current.EndTime)
	rule := choose(patch.Rule, choose(current.RecurrenceRule, ""))
	if strings.TrimSpace(rule) == "" {
		rule = ""
	}
	if current.RecurrenceMasterID != nil && patch.Rule != nil && rule != "" {
		return bad("A modified occurrence cannot have a recurrence rule")
	}
	if rule != "" && (creating || patch.Rule != nil || start != nil || patch.StartTimezone != nil) {
		snapped, err := snapStart(op.ctx, rule, first, startTZ)
		if err != nil {
			return err
		}
		if !snapped.Equal(first) {
			duration := last.Sub(first)
			if end == nil && !creating {
				duration = current.EndTime.Sub(current.StartTime)
			}
			first, last = snapped, snapped.Add(duration)
		}
	}
	if last.Before(first) {
		return invalid("end_time must be on or after start_time")
	}
	m.SetStartTime(first)
	m.SetEndTime(last)
	m.SetStartTimezone(startTZ)
	m.SetEndTimezone(endTZ)
	if patch.Rule != nil {
		if rule == "" {
			if !creating {
				m.ClearRecurrenceRule()
			}
		} else {
			m.SetRecurrenceRule(rule)
		}
	}
	if patch.Status != nil {
		m.SetStatus(*patch.Status)
	}
	if patch.IsAllDay != nil {
		m.SetIsAllDay(*patch.IsAllDay)
	}
	if patch.OrganizerEmail != nil {
		m.SetOrganizerEmail(*patch.OrganizerEmail)
	}
	if patch.Color != nil {
		if *patch.Color != "" {
			m.SetColor(*patch.Color)
		} else if !creating {
			m.ClearColor()
		}
	}
	if c := patch.Conference; c != nil {
		for _, field := range []struct {
			value *string
			set   func(string)
		}{{c.Provider, m.SetConferenceProvider}, {c.JoinURL, m.SetConferenceJoinURL},
			{c.ID, m.SetConferenceID}, {c.Passcode, m.SetConferencePasscode}} {
			if field.value != nil {
				field.set(*field.value)
			}
		}
	}
	return nil
}

func (op operation) deleteEvent(id string) (*ent.CalendarEvent, error) {
	event, err := op.event(id, false)
	if err != nil {
		return nil, err
	}
	err = op.db.CalendarEvent.Update().Where(ev.CalendarIDEQ(event.CalendarID), ev.Or(ev.IDEQ(id), ev.RecurrenceMasterIDEQ(id)), ev.IsDeleted(false)).
		SetIsDeleted(true).Exec(op.ctx)
	return event, err
}
