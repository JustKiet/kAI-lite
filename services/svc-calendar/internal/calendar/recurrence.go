package calendar

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent"
	ev "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/calendarevent"
	ex "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/recurrenceexception"
	"github.com/teambition/rrule-go"
)

func parseRule(value string, start time.Time, timezone string) (*rrule.ROption, error) {
	loc, err := readZone(timezone)
	if err != nil {
		loc = time.UTC
	}
	raw := strings.TrimPrefix(strings.ToUpper(strings.TrimSpace(value)), "RRULE:")
	seen := make(map[string]bool)
	for part := range strings.SplitSeq(raw, ";") {
		key, content, valid := strings.Cut(part, "=")
		if !valid || content == "" || seen[key] {
			return nil, bad("Invalid recurrence rule")
		}
		seen[key] = true
	}
	options, err := rrule.StrToROptionInLocation(raw, loc)
	if err != nil || !seen["FREQ"] || seen["COUNT"] && options.Count < 1 || seen["INTERVAL"] && options.Interval < 1 {
		return nil, bad("Invalid recurrence rule")
	}
	options.Dtstart = start.In(loc)
	return options, nil
}

func compileRule(options *rrule.ROption) (*rrule.RRule, error) {
	rule, err := rrule.NewRRule(*options)
	if err != nil {
		return nil, bad("Invalid recurrence rule: " + err.Error())
	}
	if !reachableTimeOfDay(options) {
		return nil, bad("Invalid recurrence rule: the interval never reaches the specified time of day")
	}
	return rule, nil
}

func reachableTimeOfDay(options *rrule.ROption) bool {
	// The iterator searches by stepping through clock values. An incompatible
	// interval and clock filter would otherwise make that search loop forever.
	if options.Freq < rrule.HOURLY ||
		(len(options.Byhour) == 0 && len(options.Byminute) == 0 && len(options.Bysecond) == 0) {
		return true
	}
	const day = 24 * 60 * 60
	units := [...]int{3600, 60, 1}
	unit := units[options.Freq-rrule.HOURLY]
	hour, minute, second := options.Dtstart.Clock()
	start := hour*3600 + minute*60 + second
	step := max(1, options.Interval) % (day / unit) * unit
	for next := start; ; {
		if (len(options.Byhour) == 0 || slices.Contains(options.Byhour, next/3600)) &&
			(unit > 60 || len(options.Byminute) == 0 || slices.Contains(options.Byminute, next/60%60)) &&
			(unit > 1 || len(options.Bysecond) == 0 || slices.Contains(options.Bysecond, next%60)) {
			return true
		}
		next = (next + step) % day
		if next == start {
			return false
		}
	}
}

func snapStart(ctx context.Context, value string, start time.Time, timezone string) (time.Time, error) {
	options, err := parseRule(value, start, timezone)
	if err != nil {
		return time.Time{}, err
	}
	bound := start.AddDate(10, 0, 0)
	if options.Until.IsZero() || options.Until.After(bound) {
		options.Until = bound
	}
	rule, err := compileRule(options)
	if err != nil {
		return time.Time{}, err
	}
	if err := ctx.Err(); err != nil {
		return time.Time{}, err
	}
	if first, ok := rule.Iterator()(); ok {
		return first, nil
	}
	return time.Time{}, bad("Invalid recurrence rule: RRULE produces no occurrences")
}

type occurrencePosition struct {
	options *rrule.ROption
	before  int
}

func (op operation) occurrence(master *ent.CalendarEvent, target time.Time) (occurrencePosition, error) {
	options, err := parseRule(choose(master.RecurrenceRule, ""), master.StartTime, master.StartTimezone)
	if err != nil {
		return occurrencePosition{}, err
	}
	rule, err := compileRule(options)
	if err != nil {
		return occurrencePosition{}, err
	}
	next := rule.Iterator()
	var before int
	var previous time.Time
	var nearest []string
	for slot, ok := next(); ok; slot, ok = next() {
		if err := op.ctx.Err(); err != nil {
			return occurrencePosition{}, err
		}
		if slot.Equal(target) {
			return occurrencePosition{options, before}, nil
		}
		if slot.Before(target) {
			previous = slot
			before++
			continue
		}
		if !previous.IsZero() {
			nearest = append(nearest, previous.Format(isoFormat))
		}
		nearest = append(nearest, slot.Format(isoFormat))
		if following, ok := next(); ok {
			nearest = append(nearest, following.Format(isoFormat))
		}
		break
	}
	if len(nearest) == 0 && !previous.IsZero() {
		nearest = append(nearest, previous.Format(isoFormat))
	}
	if len(nearest) == 0 {
		nearest = []string{"none"}
	}
	return occurrencePosition{}, bad(fmt.Sprintf(
		"%s is not an occurrence of this series. Nearest occurrences: %s. Use recurrence_original_start from get_unified_events.",
		target.Format(isoFormat), strings.Join(nearest, ", ")))
}

func (op operation) master(id string) (*ent.CalendarEvent, error) {
	event, err := op.event(id, false)
	if err != nil {
		return nil, err
	}
	if choose(event.RecurrenceRule, "") == "" || event.RecurrenceMasterID != nil {
		return nil, bad("Event is not a recurring event")
	}
	return event, nil
}

type cancelInput struct {
	OriginalStart string `json:"original_start"`
}

type modifyInput struct {
	OriginalStart string `json:"original_start"`
	eventTiming
}

type splitInput struct {
	SplitAt string  `json:"split_at"`
	NewRule *string `json:"new_rrule,omitempty"`
	eventTiming
}

func (op operation) cancelInstance(id string, input cancelInput) (*ent.CalendarEvent, error) {
	master, err := op.master(id)
	if err != nil {
		return nil, err
	}
	target, err := parseTime(input.OriginalStart, "original_start")
	if err != nil {
		return nil, err
	}
	existing, err := master.QueryExceptions().Where(ex.OriginalStartEQ(target)).Exist(op.ctx)
	if err != nil {
		return nil, err
	}
	updated, err := op.db.CalendarEvent.Update().Where(ev.CalendarIDEQ(master.CalendarID), ev.RecurrenceMasterIDEQ(id), ev.RecurrenceOriginalStartEQ(target),
		ev.IsDeleted(false)).SetIsDeleted(true).Save(op.ctx)
	if err != nil || existing {
		return master, err
	}
	if updated == 0 {
		if _, err := op.occurrence(master, target); err != nil {
			return nil, err
		}
	}
	return master, op.db.RecurrenceException.Create().SetMasterEventID(id).SetOriginalStart(target).Exec(op.ctx)
}

func eventCopy(builder *ent.CalendarEventCreate, source *ent.CalendarEvent) *ent.CalendarEventCreate {
	return builder.SetCalendarID(source.CalendarID).SetTitle(source.Title).SetNillableDescription(source.Description).
		SetNillableLocation(source.Location).SetStatus(source.Status).SetIsAllDay(source.IsAllDay).
		SetNillableOrganizerEmail(source.OrganizerEmail).SetNillableOrganizerName(source.OrganizerName).
		SetNillableColor(source.Color).SetNillableConferenceProvider(source.ConferenceProvider).
		SetNillableConferenceJoinURL(source.ConferenceJoinURL).SetNillableConferenceID(source.ConferenceID).
		SetNillableConferencePasscode(source.ConferencePasscode)
}

func (op operation) modifyInstance(id string, input modifyInput) (*ent.CalendarEvent, error) {
	master, err := op.master(id)
	if err != nil {
		return nil, err
	}
	target, err := parseTime(input.OriginalStart, "original_start")
	if err != nil {
		return nil, err
	}
	// Older databases may contain multiple deleted rows for the same slot.
	existing, err := master.QueryModifiedInstances().Where(ev.CalendarIDEQ(master.CalendarID), ev.RecurrenceOriginalStartEQ(target)).
		Order(ev.ByIsDeleted(), ev.ByUpdatedAt(), ev.ByID()).First(op.ctx)
	copied := ent.IsNotFound(err)
	if err != nil && !copied {
		return nil, err
	}
	if copied || existing.IsDeleted {
		if _, err := op.occurrence(master, target); err != nil {
			return nil, err
		}
	}
	if copied {
		existing = master
	}
	template := *existing
	template.RecurrenceRule = nil
	if copied {
		template.StartTime = target
		template.EndTime = target.Add(master.EndTime.Sub(master.StartTime))
	}
	if input.Start != nil && input.End == nil {
		start, err := parseTime(*input.Start, "start_time")
		if err != nil {
			return nil, err
		}
		template.EndTime = start.Add(template.EndTime.Sub(template.StartTime))
	}
	if _, err := op.db.RecurrenceException.Delete().Where(ex.MasterEventIDEQ(id), ex.OriginalStartEQ(target)).Exec(op.ctx); err != nil {
		return nil, err
	}
	if copied {
		create := eventCopy(op.db.CalendarEvent.Create(), master).
			SetRecurrenceMasterID(id).SetRecurrenceOriginalStart(target)
		if err := op.applyEvent(create.Mutation(), template, eventPatch{eventTiming: input.eventTiming}, true); err != nil {
			return nil, err
		}
		return create.Save(op.ctx)
	}
	update := existing.Update().SetIsDeleted(false)
	if err := op.applyEvent(update.Mutation(), template, eventPatch{eventTiming: input.eventTiming}, false); err != nil {
		return nil, err
	}
	return update.Save(op.ctx)
}

func truncateRule(options rrule.ROption, split time.Time) string {
	options.Count = 0
	options.Until = split.Add(-time.Nanosecond).UTC().Truncate(time.Second)
	return options.RRuleString()
}

func (op operation) splitSeries(id string, input splitInput) (*ent.CalendarEvent, error) {
	master, err := op.master(id)
	if err != nil {
		return nil, err
	}
	split, err := parseTime(input.SplitAt, "split_at")
	if err != nil {
		return nil, err
	}
	point, err := op.occurrence(master, split)
	if err != nil {
		return nil, err
	}
	start, err := optionalTime(input.Start, "start_time")
	if err != nil {
		return nil, err
	}
	newStart := choose(start, split)
	following := *point.options
	if following.Count > 0 {
		following.Count -= point.before
	}
	if !following.Until.IsZero() {
		following.Until = following.Until.Add(newStart.Sub(split))
	}
	if choose(input.NewRule, "") != "" {
		replacement, err := parseRule(*input.NewRule, newStart, master.StartTimezone)
		if err != nil {
			return nil, err
		}
		if replacement.RRuleString() != point.options.RRuleString() {
			if replacement.Count == 0 && replacement.Until.IsZero() {
				replacement.Count, replacement.Until = following.Count, following.Until
			}
			following = *replacement
		}
	}
	nextRule := following.RRuleString()
	startTZ, err := zone(choose(input.StartTimezone, ""), master.StartTimezone, "start_timezone")
	if err != nil {
		return nil, err
	}
	snapped, err := snapStart(op.ctx, nextRule, newStart, startTZ)
	if err != nil {
		return nil, err
	}
	template := *master
	template.StartTime = snapped
	template.EndTime = snapped.Add(master.EndTime.Sub(master.StartTime))
	input.Start = nil
	create := eventCopy(op.db.CalendarEvent.Create(), master)
	if err := op.applyEvent(create.Mutation(), template, eventPatch{eventTiming: input.eventTiming}, true); err != nil {
		return nil, err
	}
	if err := master.Update().SetRecurrenceRule(truncateRule(*point.options, split)).Exec(op.ctx); err != nil {
		return nil, err
	}
	newMaster, err := create.SetRecurrenceRule(nextRule).Save(op.ctx)
	if err != nil {
		return nil, err
	}
	if err := op.db.CalendarEvent.Update().Where(ev.CalendarIDEQ(master.CalendarID), ev.RecurrenceMasterIDEQ(id), ev.RecurrenceOriginalStartGTE(split)).
		SetRecurrenceMasterID(newMaster.ID).Exec(op.ctx); err != nil {
		return nil, err
	}
	err = op.db.RecurrenceException.Update().Where(ex.MasterEventIDEQ(id), ex.OriginalStartGTE(split)).
		SetMasterEventID(newMaster.ID).Exec(op.ctx)
	return newMaster, err
}

func (op operation) deleteFollowing(id, input string) (*ent.CalendarEvent, error) {
	master, err := op.master(id)
	if err != nil {
		return nil, err
	}
	split, err := parseTime(input, "split_at")
	if err != nil {
		return nil, err
	}
	point, err := op.occurrence(master, split)
	if err != nil {
		return nil, err
	}
	if err := master.Update().SetRecurrenceRule(truncateRule(*point.options, split)).Exec(op.ctx); err != nil {
		return nil, err
	}
	err = op.db.CalendarEvent.Update().Where(ev.CalendarIDEQ(master.CalendarID), ev.RecurrenceMasterIDEQ(id),
		ev.RecurrenceOriginalStartGTE(split), ev.IsDeleted(false)).
		SetIsDeleted(true).Exec(op.ctx)
	return master, err
}
