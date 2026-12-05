package calendar

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type toolEventID struct {
	EventID string `json:"event_id" jsonschema:"Event ID. Use the series master ID for recurrence operations."`
}

type toolWindow struct {
	Start string `json:"start_after" jsonschema:"Start of the window as ISO 8601 with a UTC offset."`
	End   string `json:"end_before" jsonschema:"End of the window as ISO 8601 with a UTC offset."`
}

type toolListEvents struct {
	CalendarID string  `json:"calendar_id"`
	Start      *string `json:"start_after,omitempty" jsonschema:"The event must end after this ISO 8601 bound."`
	End        *string `json:"end_before,omitempty" jsonschema:"The event must start before this ISO 8601 bound."`
}

type toolCreateEvent struct {
	Title          string   `json:"title"`
	Start          string   `json:"start_time" jsonschema:"ISO 8601 start with a UTC offset."`
	End            string   `json:"end_time" jsonschema:"ISO 8601 end with a UTC offset."`
	CalendarID     string   `json:"calendar_id,omitempty" jsonschema:"Defaults to the primary calendar, which is created on first use."`
	Timezone       string   `json:"timezone,omitempty" jsonschema:"IANA timezone, such as Europe/Berlin. Defaults to the calendar timezone."`
	Description    *string  `json:"description,omitempty"`
	Location       *string  `json:"location,omitempty"`
	IsAllDay       bool     `json:"is_all_day,omitempty"`
	Rule           *string  `json:"recurrence_rule,omitempty" jsonschema:"RFC 5545 recurrence rule."`
	AttendeeEmails []string `json:"attendee_emails,omitempty"`
	Color          *string  `json:"color,omitempty"`
}

type toolCreateRecurring struct {
	toolCreateEvent
	Frequency  string   `json:"frequency,omitempty" jsonschema:"DAILY, WEEKLY, MONTHLY or YEARLY. Supply a frequency or a raw recurrence_rule."`
	Interval   *int     `json:"interval,omitempty" jsonschema:"Repeat every N periods. Defaults to 1."`
	ByWeekday  []string `json:"by_weekday,omitempty" jsonschema:"Weekday codes, such as MO, WE and FR."`
	ByMonthDay []int    `json:"by_month_day,omitempty" jsonschema:"Month days from 1 to 31 or from -31 to -1."`
	Until      *string  `json:"until,omitempty" jsonschema:"Last possible occurrence as ISO 8601. Use until or count."`
	Count      *int     `json:"count,omitempty" jsonschema:"Total number of occurrences, including the first."`
}

type toolTimeEdit struct {
	Title       *string `json:"title,omitempty"`
	Description *string `json:"description,omitempty"`
	Location    *string `json:"location,omitempty"`
	Start       *string `json:"start_time,omitempty" jsonschema:"ISO 8601 start with a UTC offset."`
	End         *string `json:"end_time,omitempty" jsonschema:"ISO 8601 end with a UTC offset."`
	Timezone    *string `json:"timezone,omitempty" jsonschema:"IANA timezone for the new times."`
}

func (input toolTimeEdit) timing(keepZone bool) eventTiming {
	result := eventTiming{Title: input.Title, Description: input.Description, Location: input.Location, Start: input.Start, End: input.End}
	if keepZone || input.Start != nil || input.End != nil {
		result.StartTimezone, result.EndTimezone = input.Timezone, input.Timezone
	}
	return result
}

type toolUpdateEvent struct {
	toolEventID
	toolTimeEdit
	IsAllDay *bool   `json:"is_all_day,omitempty"`
	Color    *string `json:"color,omitempty" jsonschema:"An empty string restores the calendar color."`
	Rule     *string `json:"recurrence_rule,omitempty" jsonschema:"RFC 5545 recurrence rule."`
}

type toolAddAttendees struct {
	toolEventID
	Emails []string `json:"emails"`
}

type toolCancelInstance struct {
	toolEventID
	OriginalStart string `json:"original_start" jsonschema:"Exact recurrence_original_start value from get_unified_events."`
}

type toolModifyInstance struct {
	toolCancelInstance
	toolTimeEdit
}

type toolDeleteFollowing struct {
	toolEventID
	SplitAt string `json:"split_at" jsonschema:"The recurrence_original_start of the first affected occurrence."`
}

type toolSplitSeries struct {
	toolDeleteFollowing
	toolTimeEdit
	NewRule *string `json:"new_rrule,omitempty" jsonschema:"Replacement RFC 5545 rule. Defaults to the remainder of the original series."`
}

type toolMutationResult struct {
	Message       string `json:"message"`
	EventID       string `json:"event_id"`
	CalendarID    string `json:"calendar_id"`
	StartTime     string `json:"start_time,omitempty"`
	OriginalStart string `json:"original_start,omitempty"`
}

func registerTool[I, O any](s *Service, server *mcp.Server, name, description string, write bool, fn func(operation, I) (O, error)) {
	mcp.AddTool(server, &mcp.Tool{Name: name, Description: description},
		func(ctx context.Context, _ *mcp.CallToolRequest, input I) (*mcp.CallToolResult, any, error) {
			userID, ok := auth.MCPUserID(ctx)
			if !ok || userID == "" {
				return nil, nil, auth.ErrUnauthenticated
			}
			result, err := run(ctx, s, userID, "", write, func(op operation) (O, error) { return fn(op, input) })
			if err != nil {
				return nil, nil, s.problem(ctx, err)
			}
			return nil, result, nil
		})
}

func (s *Service) mcpHandler() http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "Calendar", Version: "1"}, nil)

	registerTool(s, server, "list_calendars", "List the current user's calendars, including their timezones and visibility.", false,
		func(op operation, _ empty) ([]calendarResponse, error) {
			rows, err := op.calendars("")
			return records(rows, calendarView), err
		})
	registerTool(s, server, "get_unified_events", "List occurrences across visible calendars in a time window. Use recurrence_original_start when editing an occurrence.", false,
		func(op operation, input toolWindow) ([]occurrenceView, error) {
			window, err := parseWindow(&input.Start, &input.End)
			if err != nil {
				return nil, err
			}
			return op.unified(window)
		})
	registerTool(s, server, "list_events", "List events stored in a calendar. Recurring events appear as series masters.", false,
		func(op operation, input toolListEvents) ([]eventResponse, error) {
			window, err := parseWindow(input.Start, input.End)
			if err != nil {
				return nil, err
			}
			rows, err := op.events(input.CalendarID, window)
			return records(rows, eventView), err
		})
	registerTool(s, server, "get_event_detail", "Get an event with its attendees.", false,
		func(op operation, input toolEventID) (eventResponse, error) {
			row, err := op.event(input.EventID, true)
			return viewResult(row, err, eventView)
		})
	registerTool(s, server, "create_event", "Create an event. When calendar_id is omitted, use or create the primary calendar.", true, createToolEvent)
	registerTool(s, server, "create_recurring_event", "Create an event that repeats in its local timezone, using a frequency or RFC 5545 rule.", true,
		func(op operation, input toolCreateRecurring) (eventResponse, error) {
			rule, err := buildToolRule(input)
			if err != nil {
				return eventResponse{}, err
			}
			input.Rule = &rule
			return createToolEvent(op, input.toolCreateEvent)
		})
	registerTool(s, server, "update_event", "Update an event or the master of a recurring series.", true,
		func(op operation, input toolUpdateEvent) (eventResponse, error) {
			patch := eventPatch{eventTiming: input.timing(false), IsAllDay: input.IsAllDay, Color: input.Color, Rule: input.Rule}
			row, err := op.updateEvent(input.EventID, patch)
			return viewResult(row, err, eventView)
		})
	registerTool(s, server, "delete_event", "Delete an event or an entire recurring series.", true,
		func(op operation, input toolEventID) (toolMutationResult, error) {
			row, err := op.deleteEvent(input.EventID)
			if err != nil {
				return toolMutationResult{}, err
			}
			return toolMutationResult{Message: fmt.Sprintf("Event %s deleted.", row.ID),
				EventID: row.ID, CalendarID: row.CalendarID, StartTime: eventView(row).Start}, nil
		})
	registerTool(s, server, "add_attendees", "Add email addresses as attendees of an event.", true,
		func(op operation, input toolAddAttendees) ([]attendeeResponse, error) {
			rows, err := op.addAttendees(input.EventID, emailAttendees(input.Emails))
			return records(rows, attendeeView), err
		})
	registerTool(s, server, "cancel_recurring_instance", "Cancel one occurrence by its original start time.", true,
		func(op operation, input toolCancelInstance) (toolMutationResult, error) {
			row, err := op.cancelInstance(input.EventID, cancelInput{OriginalStart: input.OriginalStart})
			if err != nil {
				return toolMutationResult{}, err
			}
			return toolMutationResult{Message: fmt.Sprintf("Instance at %s cancelled.", input.OriginalStart),
				EventID: row.ID, CalendarID: row.CalendarID, OriginalStart: input.OriginalStart}, nil
		})
	registerTool(s, server, "modify_recurring_instance", "Edit one occurrence by its original start time.", true,
		func(op operation, input toolModifyInstance) (eventResponse, error) {
			row, err := op.modifyInstance(input.EventID, modifyInput{OriginalStart: input.OriginalStart, eventTiming: input.timing(false)})
			return viewResult(row, err, eventView)
		})
	registerTool(s, server, "split_event_series", "Edit a recurring series from an occurrence onward. Carries over its remaining end unless the replacement rule supplies one.", true,
		func(op operation, input toolSplitSeries) (eventResponse, error) {
			row, err := op.splitSeries(input.EventID, splitInput{SplitAt: input.SplitAt, NewRule: input.NewRule, eventTiming: input.timing(true)})
			return viewResult(row, err, eventView)
		})
	registerTool(s, server, "delete_this_and_following", "Remove an occurrence and every following occurrence of its series.", true,
		func(op operation, input toolDeleteFollowing) (toolMutationResult, error) {
			row, err := op.deleteFollowing(input.EventID, input.SplitAt)
			if err != nil {
				return toolMutationResult{}, err
			}
			return toolMutationResult{Message: fmt.Sprintf("Series truncated at %s.", input.SplitAt),
				EventID: row.ID, CalendarID: row.CalendarID, OriginalStart: input.SplitAt}, nil
		})
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
}

func createToolEvent(op operation, input toolCreateEvent) (eventResponse, error) {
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

func buildToolRule(input toolCreateRecurring) (string, error) {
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
