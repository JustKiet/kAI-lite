import { CalendarDateTime } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import type { CalendarRecord, EventOccurrence, EventRecord } from '../platform/calendar';
import {
  checkDraft, deleteCall, draftFor, moveStart, saveCall, scopeChoices, type EventDraft,
} from './draft';
import { NO_RECURRENCE, type Recurrence } from './recurrence';
import { atTime } from './time';
import { parseDate } from '@internationalized/date';

const HCM = 'Asia/Ho_Chi_Minh';

const calendars = [
  { id: 'cal-work', name: 'Work', is_primary: false },
  { id: 'cal-personal', name: 'Personal', is_primary: true },
] as CalendarRecord[];

function occurrence(extra: Partial<EventOccurrence> = {}): EventOccurrence {
  return {
    calendar_id: 'cal-work', title: 'Standup', description: 'Daily sync', location: 'Room 2A', status: 'confirmed',
    start_time: '2026-10-09T09:00:00+07:00', end_time: '2026-10-09T09:15:00+07:00', start_timezone: HCM, end_timezone: HCM,
    is_all_day: false, organizer_email: null, color: null, conference: null, recurrence_master_id: null, is_corrupted: false,
    corruption_reason: null, event_id: 'ev-1', is_recurring: false, recurrence_original_start: null, ...extra,
  };
}

const series = (extra: Partial<EventOccurrence> = {}) => occurrence({
  event_id: 'ev-1', is_recurring: true, recurrence_master_id: 'ev-1', recurrence_original_start: '2026-10-09T09:00:00+07:00', ...extra,
});

const master = { id: 'ev-1', start_time: '2026-10-05T09:00:00+07:00', end_time: '2026-10-05T09:15:00+07:00', start_timezone: HCM, end_timezone: HCM, recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' } as EventRecord;

function open(target: EventOccurrence, patch: Partial<EventDraft> = {}) {
  // A single event has no series master: its record has no rule.
  const original = draftFor({ mode: 'edit', occurrence: target }, calendars, HCM, target.is_recurring ? master : null);
  return { original, draft: { ...original, ...patch } };
}

describe('the draft', () => {
  it('opens a new event on the primary calendar, an hour long, in the viewer zone', () => {
    const start = atTime(parseDate('2026-10-09'), 14, 0, HCM);
    const draft = draftFor({ mode: 'create', start }, calendars, HCM);
    expect(draft.calendarId).toBe('cal-personal');
    expect([draft.start?.toString(), draft.end?.toString()]).toEqual(['2026-10-09T14:00:00', '2026-10-09T15:00:00']);
    expect(draft.recurrence).toEqual(NO_RECURRENCE);
  });

  it('opens an all-day click as one all-day date', () => {
    const draft = draftFor({ mode: 'create', start: atTime(parseDate('2026-10-09'), 0, 0, HCM), allDay: true }, calendars, HCM);
    expect([draft.allDay, draft.start?.toString(), draft.end?.toString()]).toEqual([true, '2026-10-09T00:00:00', '2026-10-09T00:00:00']);
  });

  it('shows the last day of an all-day event, not the exclusive end', () => {
    const draft = draftFor({ mode: 'edit', occurrence: occurrence({ is_all_day: true, start_time: '2026-10-07T00:00:00+07:00', end_time: '2026-10-09T00:00:00+07:00' }) }, calendars, HCM);
    expect([draft.start?.toString(), draft.end?.toString()]).toEqual(['2026-10-07T00:00:00', '2026-10-08T00:00:00']);
  });

  it('keeps the duration when the start moves', () => {
    const { draft } = open(occurrence());
    const moved = moveStart(draft, new CalendarDateTime(2026, 10, 9, 14, 0), HCM);
    expect(moved.end?.toString()).toBe('2026-10-09T14:15:00');
  });

  it('asks for a title, both times and an end after the start', () => {
    const { draft } = open(occurrence());
    expect(checkDraft({ ...draft, title: '  ' }, HCM)).toBe('title');
    expect(checkDraft({ ...draft, end: null }, HCM)).toBe('times');
    expect(checkDraft({ ...draft, end: draft.start }, HCM)).toBe('order');
    expect(checkDraft(draft, HCM)).toBeNull();
  });
});

describe('saving', () => {
  it('creates an event with offsets in the viewer zone and no colour when it follows the calendar', () => {
    const draft = draftFor({ mode: 'create', start: atTime(parseDate('2026-10-09'), 14, 0, HCM) }, calendars, HCM);
    const call = saveCall({ draft: { ...draft, title: ' Review ' }, original: draft, timeZone: HCM, occurrence: null, repeatTouched: false, scope: 'all' });
    expect(call).toEqual({
      kind: 'create',
      body: {
        title: 'Review', description: '', location: '', start_time: '2026-10-09T14:00:00+07:00', end_time: '2026-10-09T15:00:00+07:00',
        start_timezone: HCM, end_timezone: HCM, is_all_day: false, calendar_id: 'cal-personal',
      },
    });
  });

  it('creates a repeating event with its rule', () => {
    const draft = draftFor({ mode: 'create', start: atTime(parseDate('2026-10-09'), 14, 0, HCM) }, calendars, HCM);
    const recurrence: Recurrence = { ...NO_RECURRENCE, frequency: 'WEEKLY' };
    const call = saveCall({ draft: { ...draft, title: 'Review', recurrence }, original: draft, timeZone: HCM, occurrence: null, repeatTouched: true, scope: 'all' });
    expect(call.kind === 'create' && call.body.recurrence_rule).toBe('FREQ=WEEKLY;BYDAY=FR');
  });

  it('creates an all-day event from midnight to the next midnight', () => {
    const draft = draftFor({ mode: 'create', start: atTime(parseDate('2026-10-09'), 0, 0, HCM), allDay: true }, calendars, HCM);
    const call = saveCall({ draft: { ...draft, title: 'Holiday' }, original: draft, timeZone: HCM, occurrence: null, repeatTouched: false, scope: 'all' });
    expect(call.kind === 'create' && [call.body.start_time, call.body.end_time, call.body.is_all_day]).toEqual(['2026-10-09T00:00:00+07:00', '2026-10-10T00:00:00+07:00', true]);
  });

  it('sends only the text of a single event that did not move, and clears a colour it no longer has', () => {
    const target = occurrence({ color: 'blue-3' });
    const { original, draft } = open(target, { title: 'Standup (moved room)', colour: 'calendar' });
    const call = saveCall({ draft, original, timeZone: HCM, occurrence: target, repeatTouched: false, scope: 'all' });
    expect(call).toEqual({ kind: 'update', id: 'ev-1', body: { title: 'Standup (moved room)', description: 'Daily sync', location: 'Room 2A', color: '' } });
  });

  it('adds a repeat to a single event only when the person chose one', () => {
    const target = occurrence();
    const { original, draft } = open(target, { recurrence: { ...NO_RECURRENCE, frequency: 'DAILY' } });
    const call = saveCall({ draft, original, timeZone: HCM, occurrence: target, repeatTouched: true, scope: 'all' });
    expect(call.kind === 'update' && call.body.recurrence_rule).toBe('FREQ=DAILY');
  });

  it('sends times in the event own zone once they change', () => {
    const target = occurrence();
    const { original, draft } = open(target, { start: new CalendarDateTime(2026, 10, 9, 10, 0), end: new CalendarDateTime(2026, 10, 9, 10, 30) });
    const call = saveCall({ draft, original, timeZone: 'Europe/Berlin', occurrence: target, repeatTouched: false, scope: 'all' });
    // 10:00 in Berlin (+02:00) is 15:00 in Ho Chi Minh City: the event keeps its own zone.
    expect(call.kind === 'update' && [call.body.start_time, call.body.start_timezone]).toEqual(['2026-10-09T15:00:00+07:00', HCM]);
  });

  it('changes one occurrence with modify-instance, text and times only', () => {
    const target = series();
    const { original, draft } = open(target, { title: 'Standup (late)', start: new CalendarDateTime(2026, 10, 9, 10, 0), end: new CalendarDateTime(2026, 10, 9, 10, 15) });
    const call = saveCall({ draft, original, timeZone: HCM, occurrence: target, master, repeatTouched: false, scope: 'this' });
    expect(call).toEqual({
      kind: 'modifyInstance', masterId: 'ev-1', originalStart: '2026-10-09T09:00:00+07:00',
      changes: {
        title: 'Standup (late)', description: 'Daily sync', location: 'Room 2A', start_time: '2026-10-09T10:00:00+07:00',
        end_time: '2026-10-09T10:15:00+07:00', start_timezone: HCM, end_timezone: HCM,
      },
    });
  });

  it('splits the series for this and following, with the new rule only when the repeat changed', () => {
    const target = series();
    const { original, draft } = open(target, { title: 'Standup v2' });
    const same = saveCall({ draft, original, timeZone: HCM, occurrence: target, master, repeatTouched: false, scope: 'following' });
    expect(same).toMatchObject({ kind: 'split', masterId: 'ev-1', splitAt: '2026-10-09T09:00:00+07:00' });
    expect(same.kind === 'split' && 'new_rrule' in same.changes).toBe(false);
    const changed = saveCall({
      draft: { ...draft, recurrence: { ...NO_RECURRENCE, frequency: 'DAILY' } }, original, timeZone: HCM, occurrence: target, master, repeatTouched: true, scope: 'following',
    });
    expect(changed.kind === 'split' && changed.changes.new_rrule).toBe('FREQ=DAILY');
  });

  it('moves the whole series by as much as the occurrence moved', () => {
    const target = series();
    const { original, draft } = open(target, { start: new CalendarDateTime(2026, 10, 9, 10, 0), end: new CalendarDateTime(2026, 10, 9, 10, 15) });
    const call = saveCall({ draft, original, timeZone: HCM, occurrence: target, master, repeatTouched: false, scope: 'all' });
    // The master starts on Monday 5 October at 09:00; an hour later is 10:00 on the same Monday.
    expect(call).toMatchObject({ kind: 'update', id: 'ev-1', body: { start_time: '2026-10-05T10:00:00+07:00', end_time: '2026-10-05T10:15:00+07:00' } });
  });

  it('clears the rule when a series stops repeating', () => {
    const target = series();
    const { original, draft } = open(target, { recurrence: NO_RECURRENCE });
    const call = saveCall({ draft, original, timeZone: HCM, occurrence: target, master, repeatTouched: true, scope: 'all' });
    expect(call.kind === 'update' && call.body.recurrence_rule).toBe('');
  });
});

describe('which part of a series a change may apply to', () => {
  it('starts on this event when nothing about the pattern changed', () => {
    expect(scopeChoices({ repeatTouched: false, wholeSeries: false, endsRepeat: false })).toEqual({ initial: 'this', blocked: {} });
  });

  it('blocks this event when the repeat pattern changed', () => {
    expect(scopeChoices({ repeatTouched: true, wholeSeries: false, endsRepeat: false })).toEqual({ initial: 'following', blocked: { this: 'newPattern' } });
  });

  it('allows only all events for colour, all day, attendees or ending the repeat', () => {
    expect(scopeChoices({ repeatTouched: false, wholeSeries: true, endsRepeat: false })).toEqual({ initial: 'all', blocked: { this: 'wholeSeries', following: 'wholeSeries' } });
    expect(scopeChoices({ repeatTouched: true, wholeSeries: false, endsRepeat: true })).toEqual({ initial: 'all', blocked: { this: 'newPattern', following: 'endsRepeat' } });
  });
});

describe('deleting', () => {
  it('deletes a single event outright', () => {
    expect(deleteCall(occurrence(), 'this')).toEqual({ kind: 'delete', id: 'ev-1' });
  });

  it('cancels one occurrence, deletes from here on, or deletes the series', () => {
    const target = series();
    expect(deleteCall(target, 'this')).toEqual({ kind: 'cancelInstance', masterId: 'ev-1', originalStart: '2026-10-09T09:00:00+07:00' });
    expect(deleteCall(target, 'following')).toEqual({ kind: 'deleteFollowing', masterId: 'ev-1', splitAt: '2026-10-09T09:00:00+07:00' });
    expect(deleteCall(target, 'all')).toEqual({ kind: 'delete', id: 'ev-1' });
  });
});
