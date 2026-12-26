/**
 * The event dialog's data: a draft, its checks, and the svc-calendar call a save or a delete becomes. Timed values
 * are wall clock in the viewer's zone (as the grid shows them); all-day values are the event's own dates.
 *
 * An existing event keeps its own zone (`start_timezone`): the service expands a series' rule in it, so times are
 * sent only when they changed, and then in that zone, as is the rule's UNTIL. A new event is made in the viewer's
 * zone. A change to an occurrence of a series applies to one of three scopes:
 *
 *   This event          -> modify-instance / cancel-instance
 *   This and following  -> split-series / delete-this-and-following
 *   All events          -> PATCH / DELETE the series master, moved by as much wall-clock time (days and minutes,
 *                          in its zone) as this occurrence moved
 *
 * modify-instance and split-series take neither colour nor all-day, so a change to either applies to all events
 * only; and a split cannot drop the repeat, so ending a repeat applies to all events too (scopeChoices).
 */
import { CalendarDate, CalendarDateTime, toCalendarDate } from '@internationalized/date';
import type { CalendarRecord, EventInput, EventOccurrence, EventPatch, EventRecord, EventTiming } from '../platform/calendar';
import { colourOf, type Colour } from './colours';
import { NO_RECURRENCE, recurrenceOf, ruleFor, type Recurrence } from './recurrence';
import { HOUR_MS, coveredDays, dayOf, instantOf, isoAt, isoWithOffset, validZone, wallDateTime } from './time';

export type ColourChoice = Colour | 'calendar';

export interface EventDraft {
  calendarId: string;
  title: string;
  allDay: boolean;
  /** Wall clock in the viewer's zone; null while a field is cleared. */
  start: CalendarDateTime | null;
  /** For an all-day event: the last day it covers (inclusive). */
  end: CalendarDateTime | null;
  location: string;
  description: string;
  colour: ColourChoice;
  recurrence: Recurrence;
}

/** What the dialog is open for: a new event at an instant, or an occurrence. */
export type Editing = { mode: 'create'; start: number; allDay?: boolean } | { mode: 'edit'; occurrence: EventOccurrence };

export const editingKey = (editing: Editing) => (editing.mode === 'edit'
  ? `${editing.occurrence.event_id}@${editing.occurrence.recurrence_original_start ?? editing.occurrence.start_time}`
  : `new@${editing.start}`);

const nfc = (value: string) => value.normalize('NFC');
const midnight = (day: CalendarDate) => new CalendarDateTime(day.year, day.month, day.day);

export const primaryCalendar = (calendars: CalendarRecord[]): CalendarRecord | undefined => calendars.find((calendar) => calendar.is_primary) ?? calendars[0];

/** The zone an existing event keeps (its own), else the viewer's. */
export function eventZone(occurrence: Pick<EventOccurrence, 'start_timezone'> | null | undefined, viewerZone: string): string {
  return occurrence && validZone(occurrence.start_timezone) ? occurrence.start_timezone : viewerZone;
}

export function draftFor(editing: Editing, calendars: CalendarRecord[], timeZone: string, master?: EventRecord | null): EventDraft {
  if (editing.mode === 'create') {
    const start = wallDateTime(editing.start, timeZone);
    return {
      calendarId: primaryCalendar(calendars)?.id ?? '',
      title: '',
      allDay: Boolean(editing.allDay),
      start: editing.allDay ? midnight(toCalendarDate(start)) : start,
      end: editing.allDay ? midnight(toCalendarDate(start)) : wallDateTime(editing.start + HOUR_MS, timeZone),
      location: '',
      description: '',
      colour: 'calendar',
      recurrence: NO_RECURRENCE,
    };
  }
  const event = editing.occurrence;
  let start: CalendarDateTime;
  let end: CalendarDateTime;
  if (event.is_all_day) {
    const [first, last] = coveredDays(event, timeZone);
    start = midnight(first);
    end = midnight(last);
  } else {
    start = wallDateTime(event.start_time, timeZone);
    end = wallDateTime(event.end_time, timeZone);
  }
  return {
    calendarId: event.calendar_id,
    title: event.title,
    allDay: event.is_all_day,
    start,
    end,
    location: event.location ?? '',
    description: event.description ?? '',
    colour: event.color ? colourOf(event.color) : 'calendar',
    recurrence: recurrenceOf(master?.recurrence_rule, eventZone(event, timeZone)),
  };
}

/** The day a rule counts from ("Weekly on Friday"): the start's date in the event's own zone. */
export function ruleDay(draft: EventDraft, viewerZone: string, zone: string): CalendarDate | null {
  if (!draft.start) return null;
  return draft.allDay ? toCalendarDate(draft.start) : dayOf(instantOf(draft.start, viewerZone), zone);
}

/** The rule the draft would save, or undefined while its start is cleared. */
export function draftRule(draft: EventDraft, viewerZone: string, zone: string): string | null | undefined {
  const day = ruleDay(draft, viewerZone, zone);
  return day ? ruleFor(draft.recurrence, day, zone) : undefined;
}

/** Start, end or all day differ from what the dialog opened with. */
export function timesChanged(draft: EventDraft, original: EventDraft): boolean {
  const same = (a: CalendarDateTime | null, b: CalendarDateTime | null) => (a && b ? a.compare(b) === 0 : a === b);
  return draft.allDay !== original.allDay || !same(draft.start, original.start) || !same(draft.end, original.end);
}

/** Colour or all day changed: the service can only apply these to a whole series. */
export const seriesWideChange = (draft: EventDraft, original: EventDraft) => draft.colour !== original.colour || draft.allDay !== original.allDay;

export type Scope = 'this' | 'following' | 'all';
export type ScopeBlock = 'newPattern' | 'wholeSeries' | 'endsRepeat';

/** Which scopes a series save may use, why the others can't, and the one chosen first. */
export function scopeChoices(opts: { repeatTouched: boolean; wholeSeries: boolean; endsRepeat: boolean }): { initial: Scope; blocked: Partial<Record<Scope, ScopeBlock>> } {
  if (opts.wholeSeries) return { initial: 'all', blocked: { this: 'wholeSeries', following: 'wholeSeries' } };
  if (opts.repeatTouched && opts.endsRepeat) return { initial: 'all', blocked: { this: 'newPattern', following: 'endsRepeat' } };
  if (opts.repeatTouched) return { initial: 'following', blocked: { this: 'newPattern' } };
  return { initial: 'this', blocked: {} };
}

/** Moving the start keeps the duration, as every calendar does. */
export function moveStart(draft: EventDraft, start: CalendarDateTime | null, timeZone: string): EventDraft {
  if (!start || !draft.start || !draft.end) return { ...draft, start };
  if (draft.allDay) {
    const days = toCalendarDate(draft.end).compare(toCalendarDate(draft.start));
    return { ...draft, start, end: midnight(toCalendarDate(start).add({ days: Math.max(days, 0) })) };
  }
  const duration = Math.max(instantOf(draft.end, timeZone) - instantOf(draft.start, timeZone), 0);
  return { ...draft, start, end: wallDateTime(instantOf(start, timeZone) + duration, timeZone) };
}

export type DraftProblem = 'title' | 'times' | 'order';

export function checkDraft(draft: EventDraft, timeZone: string): DraftProblem | null {
  if (!nfc(draft.title).trim()) return 'title';
  if (!draft.start || !draft.end) return 'times';
  if (draft.allDay) return toCalendarDate(draft.end).compare(toCalendarDate(draft.start)) < 0 ? 'order' : null;
  return instantOf(draft.end, timeZone) <= instantOf(draft.start, timeZone) ? 'order' : null;
}

type Texts = Required<Pick<EventPatch, 'title' | 'description' | 'location'>>;
type Times = Required<Pick<EventPatch, 'start_time' | 'end_time' | 'start_timezone' | 'end_timezone' | 'is_all_day'>>;

const texts = (draft: EventDraft): Texts => ({ title: nfc(draft.title).trim(), description: nfc(draft.description).trim(), location: nfc(draft.location).trim() });

/** The draft's start and end in `zone` (all day: midnights in that zone). Call after checkDraft. */
export function timesIn(draft: EventDraft, viewerZone: string, zone: string): Times {
  const start = draft.start as CalendarDateTime;
  const end = draft.end as CalendarDateTime;
  const at = draft.allDay
    ? { start_time: isoWithOffset(midnight(toCalendarDate(start)), zone), end_time: isoWithOffset(midnight(toCalendarDate(end).add({ days: 1 })), zone) }
    : { start_time: isoAt(instantOf(start, viewerZone), zone), end_time: isoAt(instantOf(end, viewerZone), zone) };
  return { ...at, start_timezone: zone, end_timezone: zone, is_all_day: draft.allDay };
}

function withoutAllDay(times: Times): EventTiming {
  return { start_time: times.start_time, end_time: times.end_time, start_timezone: times.start_timezone, end_timezone: times.end_timezone };
}

type Placed = Pick<EventOccurrence, 'start_time' | 'end_time' | 'is_all_day' | 'start_timezone' | 'end_timezone'>;

/** The series master moved by as much wall-clock time, in its zone, as `occurrence` moved to the draft's start. */
function movedMaster(draft: EventDraft, occurrence: EventOccurrence, master: EventRecord | null | undefined, viewerZone: string, zone: string): Times {
  const masterZone = eventZone(master, zone);
  const wallStart = (event: Placed, at: string) => (event.is_all_day ? midnight(coveredDays(event, at)[0]) : wallDateTime(event.start_time, at));
  const before = wallStart(occurrence, zone);
  const start = draft.start as CalendarDateTime;
  const after = draft.allDay ? midnight(toCalendarDate(start)) : wallDateTime(instantOf(start, viewerZone), zone);
  const days = toCalendarDate(after).compare(toCalendarDate(before));
  const minutes = after.hour * 60 + after.minute - (before.hour * 60 + before.minute);
  const from = wallStart(master ?? occurrence, masterZone).add({ days }).add({ minutes });
  if (draft.allDay) {
    const span = toCalendarDate(draft.end as CalendarDateTime).compare(toCalendarDate(start));
    const first = toCalendarDate(from);
    return {
      start_time: isoWithOffset(midnight(first), masterZone),
      end_time: isoWithOffset(midnight(first.add({ days: span + 1 })), masterZone),
      start_timezone: masterZone,
      end_timezone: masterZone,
      is_all_day: true,
    };
  }
  const duration = instantOf(draft.end as CalendarDateTime, viewerZone) - instantOf(start, viewerZone);
  return {
    start_time: isoWithOffset(from, masterZone),
    end_time: isoAt(instantOf(from, masterZone) + duration, masterZone),
    start_timezone: masterZone,
    end_timezone: masterZone,
    is_all_day: false,
  };
}

/** Where an occurrence sits in its series (what modify, cancel and split address). */
export function seriesOf(occurrence: EventOccurrence) {
  return {
    masterId: occurrence.recurrence_master_id ?? occurrence.event_id,
    originalStart: occurrence.recurrence_original_start ?? occurrence.start_time,
  };
}

export type SaveCall =
  | { kind: 'create'; body: EventInput }
  | { kind: 'update'; id: string; body: EventPatch }
  | { kind: 'modifyInstance'; masterId: string; originalStart: string; changes: EventTiming }
  | { kind: 'split'; masterId: string; splitAt: string; changes: EventTiming & { new_rrule?: string } };

/**
 * The call a save makes. `original` is the draft the dialog opened with; `scope` matters only for an occurrence of
 * a series; `repeatTouched` says the repeat choices were changed in this dialog. `timeZone` is the viewer's.
 */
export function saveCall(opts: {
  draft: EventDraft;
  original: EventDraft;
  timeZone: string;
  occurrence: EventOccurrence | null;
  master?: EventRecord | null;
  repeatTouched: boolean;
  scope: Scope;
}): SaveCall {
  const { draft, original, timeZone, occurrence, master, repeatTouched, scope } = opts;
  const zone = eventZone(occurrence, timeZone);
  const day = ruleDay(draft, timeZone, zone) as CalendarDate;
  const rule = ruleFor(draft.recurrence, day, zone);
  // An empty string clears an event's colour, so "calendar colour" on an event that had its own is sent as one.
  const colour = draft.colour === 'calendar' ? '' : draft.colour;
  if (!occurrence) {
    return {
      kind: 'create',
      body: {
        ...texts(draft), ...timesIn(draft, timeZone, zone), calendar_id: draft.calendarId,
        ...(draft.colour === 'calendar' ? {} : { color: draft.colour }),
        ...(rule ? { recurrence_rule: rule } : {}),
      },
    };
  }
  const moved = timesChanged(draft, original);
  if (!occurrence.is_recurring) {
    return { kind: 'update', id: occurrence.event_id, body: { ...texts(draft), ...(moved ? timesIn(draft, timeZone, zone) : {}), color: colour, ...(repeatTouched && rule ? { recurrence_rule: rule } : {}) } };
  }
  const { masterId, originalStart } = seriesOf(occurrence);
  // One occurrence and a split take text and times, never colour or all day.
  const times = moved ? withoutAllDay(timesIn(draft, timeZone, zone)) : {};
  if (scope === 'this') return { kind: 'modifyInstance', masterId, originalStart, changes: { ...texts(draft), ...times } };
  if (scope === 'following') return { kind: 'split', masterId, splitAt: originalStart, changes: { ...texts(draft), ...times, ...(repeatTouched && rule ? { new_rrule: rule } : {}) } };
  return {
    kind: 'update',
    id: masterId,
    body: {
      ...texts(draft),
      ...(moved ? movedMaster(draft, occurrence, master, timeZone, zone) : {}),
      color: colour,
      ...(repeatTouched ? { recurrence_rule: rule ?? '' } : {}),
    },
  };
}

export type DeleteCall =
  | { kind: 'delete'; id: string }
  | { kind: 'cancelInstance'; masterId: string; originalStart: string }
  | { kind: 'deleteFollowing'; masterId: string; splitAt: string };

export function deleteCall(occurrence: EventOccurrence, scope: Scope): DeleteCall {
  if (!occurrence.is_recurring) return { kind: 'delete', id: occurrence.event_id };
  const { masterId, originalStart } = seriesOf(occurrence);
  if (scope === 'this') return { kind: 'cancelInstance', masterId, originalStart };
  if (scope === 'following') return { kind: 'deleteFollowing', masterId, splitAt: originalStart };
  return { kind: 'delete', id: masterId };
}
