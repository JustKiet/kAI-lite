package calendar

import (
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

type defaultEventInput struct {
	Title          string   `json:"title"`
	Start          string   `json:"start_time"`
	End            string   `json:"end_time"`
	CalendarID     string   `json:"calendar_id,omitempty"`
	Timezone       string   `json:"timezone,omitempty"`
	Description    *string  `json:"description,omitempty"`
	Location       *string  `json:"location,omitempty"`
	IsAllDay       bool     `json:"is_all_day,omitempty"`
	Rule           *string  `json:"recurrence_rule,omitempty"`
	AttendeeEmails []string `json:"attendee_emails,omitempty"`
	Color          *string  `json:"color,omitempty"`
}

type recurringEventInput struct {
	defaultEventInput
	Frequency  string   `json:"frequency,omitempty"`
	Interval   *int     `json:"interval,omitempty"`
	ByWeekday  []string `json:"by_weekday,omitempty"`
	ByMonthDay []int    `json:"by_month_day,omitempty"`
	Until      *string  `json:"until,omitempty"`
	Count      *int     `json:"count,omitempty"`
}

type eventMutation struct {
	Message       string `json:"message"`
	EventID       string `json:"event_id"`
	CalendarID    string `json:"calendar_id"`
	StartTime     string `json:"start_time,omitempty"`
	OriginalStart string `json:"original_start,omitempty"`
}

// Internal clients can use the same REST representations as the desktop
// client, with additional operations for default calendars and mutation receipts.
func (s *Service) registerServiceREST(routes *gin.RouterGroup) {
	route(s, routes, http.MethodGet, "/calendars", http.StatusOK, listCalendars)
	s.registerEventREST(routes)
	route(s, routes, http.MethodPost, "/events/with-defaults", http.StatusCreated,
		func(op operation, _ *gin.Context, input defaultEventInput) (eventResponse, error) {
			return createDefaultEvent(op, input)
		})
	route(s, routes, http.MethodPost, "/events/recurring", http.StatusCreated,
		func(op operation, _ *gin.Context, input recurringEventInput) (eventResponse, error) {
			rule, err := buildRecurrenceRule(input)
			if err != nil {
				return eventResponse{}, err
			}
			input.Rule = &rule
			return createDefaultEvent(op, input.defaultEventInput)
		})
	route(s, routes, http.MethodPost, "/events/:id/remove", http.StatusOK,
		func(op operation, c *gin.Context, _ empty) (eventMutation, error) {
			row, err := op.deleteEvent(c.Param("id"))
			if err != nil {
				return eventMutation{}, err
			}
			return eventMutation{Message: fmt.Sprintf("Event %s deleted.", row.ID),
				EventID: row.ID, CalendarID: row.CalendarID, StartTime: eventView(row).Start}, nil
		})
	route(s, routes, http.MethodPost, "/events/:id/cancel-occurrence", http.StatusOK,
		func(op operation, c *gin.Context, input cancelInput) (eventMutation, error) {
			row, err := op.cancelInstance(c.Param("id"), input)
			if err != nil {
				return eventMutation{}, err
			}
			return eventMutation{Message: fmt.Sprintf("Instance at %s cancelled.", input.OriginalStart),
				EventID: row.ID, CalendarID: row.CalendarID, OriginalStart: input.OriginalStart}, nil
		})
	route(s, routes, http.MethodPost, "/events/:id/truncate-series", http.StatusOK,
		func(op operation, c *gin.Context, input followingInput) (eventMutation, error) {
			row, err := op.deleteFollowing(c.Param("id"), input.SplitAt)
			if err != nil {
				return eventMutation{}, err
			}
			return eventMutation{Message: fmt.Sprintf("Series truncated at %s.", input.SplitAt),
				EventID: row.ID, CalendarID: row.CalendarID, OriginalStart: input.SplitAt}, nil
		})
}

func createDefaultEvent(op operation, input defaultEventInput) (eventResponse, error) {
	calendar, err := op.targetCalendar(input.CalendarID, input.Timezone)
	if err != nil {
		return eventResponse{}, err
	}
	tz, err := zone(input.Timezone, calendar.Timezone, "timezone")
	if err != nil {
		return eventResponse{}, err
	}
	row, err := op.createEvent(eventCreate{
		CalendarID: calendar.ID, Attendees: emailAttendees(input.AttendeeEmails),
		eventPatch: eventPatch{
			eventTiming: eventTiming{Title: &input.Title, Start: &input.Start, End: &input.End, StartTimezone: &tz, EndTimezone: &tz,
				Description: input.Description, Location: input.Location},
			IsAllDay: &input.IsAllDay, Color: input.Color, Rule: input.Rule,
		},
	})
	return viewResult(row, err, eventView)
}

func emailAttendees(emails []string) []attendeeCreate {
	return records(emails, func(email string) attendeeCreate { return attendeeCreate{Email: &email} })
}

func buildRecurrenceRule(input recurringEventInput) (string, error) {
	if input.Until != nil && input.Count != nil {
		return "", invalid("Specify either until or count")
	}
	if value := choose(input.Rule, ""); value != "" {
		return value, nil
	}
	if !slices.Contains([]string{"DAILY", "WEEKLY", "MONTHLY", "YEARLY"}, input.Frequency) {
		return "", invalid("frequency must be DAILY, WEEKLY, MONTHLY or YEARLY")
	}
	interval := choose(input.Interval, 1)
	if interval < 1 || input.Count != nil && *input.Count < 1 {
		return "", invalid("interval and count must be positive")
	}
	parts := []string{"FREQ=" + input.Frequency}
	if interval != 1 {
		parts = append(parts, "INTERVAL="+strconv.Itoa(interval))
	}
	if len(input.ByWeekday) > 0 {
		for _, day := range input.ByWeekday {
			if !slices.Contains([]string{"MO", "TU", "WE", "TH", "FR", "SA", "SU"}, day) {
				return "", invalid("by_weekday must contain weekday codes")
			}
		}
		parts = append(parts, "BYDAY="+strings.Join(input.ByWeekday, ","))
	}
	if len(input.ByMonthDay) > 0 {
		for _, day := range input.ByMonthDay {
			if day == 0 || day < -31 || day > 31 {
				return "", invalid("by_month_day must contain values from 1 to 31 or -31 to -1")
			}
		}
		parts = append(parts, "BYMONTHDAY="+strings.Join(records(input.ByMonthDay, strconv.Itoa), ","))
	}
	if input.Count != nil {
		parts = append(parts, "COUNT="+strconv.Itoa(*input.Count))
	}
	if input.Until != nil {
		until, err := parseTime(*input.Until, "until")
		if err != nil {
			return "", err
		}
		parts = append(parts, "UNTIL="+until.UTC().Format("20060102T150405Z"))
	}
	return strings.Join(parts, ";"), nil
}
