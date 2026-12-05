package calendar

import (
	"database/sql"
	"sort"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent"
	cal "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/calendar"
	ev "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/calendarevent"
	pa "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/provideraccount"
)

type occurrenceView struct {
	eventFields
	EventID       string  `json:"event_id"`
	IsRecurring   bool    `json:"is_recurring"`
	OriginalStart *string `json:"recurrence_original_start"`
	start         time.Time
}

func (op operation) unified(window timeWindow) ([]occurrenceView, error) {
	if window.start == nil || window.end == nil {
		return nil, invalid("start_after and end_before are required")
	}
	start, end := *window.start, *window.end
	tx, err := op.db.BeginTx(op.ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	visible := tx.CalendarEvent.Query().Where(ev.IsDeleted(false), ev.RecurrenceMasterIDIsNil(),
		ev.HasCalendarWith(cal.IsVisible(true), cal.HasAccountWith(pa.UserIDEQ(op.userID), pa.IsActive(true))))
	overlapping := ev.And(ev.EndTimeGT(start), ev.StartTimeLT(end))
	singles, err := visible.Clone().Where(ev.Or(ev.RecurrenceRuleIsNil(), ev.RecurrenceRuleEQ("")), overlapping).All(op.ctx)
	if err != nil {
		return nil, err
	}
	masters, err := visible.Where(ev.RecurrenceRuleNotNil(), ev.RecurrenceRuleNEQ(""),
		ev.Or(ev.StartTimeLTE(end), ev.HasModifiedInstancesWith(ev.IsDeleted(false), overlapping))).
		WithExceptions().WithModifiedInstances(func(q *ent.CalendarEventQuery) { q.Where(ev.IsDeleted(false)) }).All(op.ctx)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	result := make([]occurrenceView, 0, len(singles))
	for _, event := range singles {
		result = append(result, occurrenceView{eventFields: eventView(event).eventFields, EventID: event.ID, start: event.StartTime})
	}
	const maxOccurrences = 50_000
	for _, master := range masters {
		view := occurrenceView{eventFields: eventView(master).eventFields, EventID: master.ID, IsRecurring: true, start: master.StartTime}
		view.MasterID = &master.ID
		view.OriginalStart = &view.Start
		excluded := make(map[int64]bool, len(master.Edges.Exceptions)+len(master.Edges.ModifiedInstances))
		for _, exception := range master.Edges.Exceptions {
			excluded[exception.OriginalStart.UnixMicro()] = true
		}
		for _, modified := range master.Edges.ModifiedInstances {
			if modified.CalendarID != master.CalendarID {
				continue
			}
			if modified.RecurrenceOriginalStart != nil {
				excluded[modified.RecurrenceOriginalStart.UnixMicro()] = true
			}
			if !modified.EndTime.After(start) || !modified.StartTime.Before(end) {
				continue
			}
			item := occurrenceView{eventFields: eventView(modified).eventFields, EventID: modified.ID, IsRecurring: true, start: modified.StartTime}
			if modified.RecurrenceOriginalStart != nil {
				value, _ := item.date(*modified.RecurrenceOriginalStart, master.StartTimezone, "recurrence_original_start")
				item.OriginalStart = &value
			}
			if choose(item.Color, "") == "" {
				item.Color = view.Color
			}
			result = append(result, item)
		}

		options, err := parseRule(*master.RecurrenceRule, master.StartTime, master.StartTimezone)
		if err != nil {
			view.corrupt("expand_failed:invalid_rrule")
			result = append(result, view)
			continue
		}
		// Bound the iterator to the requested window, including when there are no matches.
		if options.Until.IsZero() || options.Until.After(end) {
			options.Until = end
		}
		rule, err := compileRule(options)
		if err != nil {
			view.corrupt("expand_failed:invalid_rrule")
			result = append(result, view)
			continue
		}
		duration := master.EndTime.Sub(master.StartTime)
		next := rule.Iterator()
		for slot, ok := next(); ok; slot, ok = next() {
			if err := op.ctx.Err(); err != nil {
				return nil, err
			}
			if slot.Before(start) || slot.After(end) || excluded[slot.UnixMicro()] {
				continue
			}
			item := view
			item.start = slot
			item.Start, _ = item.date(slot, view.StartTimezone, "start_time")
			item.End, _ = item.date(slot.Add(duration), view.EndTimezone, "end_time")
			item.OriginalStart = &item.Start
			result = append(result, item)
			if len(result) > maxOccurrences {
				return nil, bad("Too many calendar occurrences. Request a smaller time window")
			}
		}
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].start.Equal(result[j].start) {
			return result[i].EventID < result[j].EventID
		}
		return result[i].start.Before(result[j].start)
	})
	return result, nil
}
