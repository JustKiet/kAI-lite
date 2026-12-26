/**
 * Calendar arithmetic in the viewer's time zone: which days a view shows, which
 * days an occurrence covers, where a timed block sits in a day column and how
 * the agenda groups events.
 *
 * Days are @internationalized/date CalendarDates (the same values React Aria's
 * calendar uses); instants are epoch milliseconds. Weeks start on Monday unless the account chose another day. All-day
 * events keep their own dates in every zone: they are dates, not instants.
 */
import {
  CalendarDate,
  CalendarDateTime,
  fromAbsolute,
  parseDate,
  startOfMonth,
  startOfWeek,
  toCalendarDate,
  toZoned,
} from '@internationalized/date';
import type { EventOccurrence } from '../platform/calendar';

export type ViewKind = 'day' | 'week' | 'month' | 'agenda';
/** The day a week starts on, as `startOfWeek` takes it. */
export type FirstDay = NonNullable<Parameters<typeof startOfWeek>[2]>;
export const VIEWS: readonly ViewKind[] = ['day', 'week', 'month', 'agenda'];
export const isViewKind = (value: unknown): value is ViewKind => typeof value === 'string' && (VIEWS as readonly string[]).includes(value);

export const AGENDA_DAYS = 30;
export const HOUR_MS = 3_600_000;
export const DAY_MINUTES = 24 * 60;
/** Pixels per hour in the time grid; the board draws 56 px rows. */
export const HOUR_PX = 56;

/** Parses an ISO 8601 timestamp. Trims fractional seconds to milliseconds, which every engine reads. */
export function instantOfIso(value: string): number {
  return Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
}

const toMs = (instant: number | string) => (typeof instant === 'number' ? instant : instantOfIso(instant));

export function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** An IANA zone this runtime knows. */
export function validZone(zone: string | null | undefined): zone is string {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Two names for one zone ("Asia/Saigon" and "Asia/Ho_Chi_Minh") count as the same. */
export function sameZone(a: string, b: string): boolean {
  const canonical = (zone: string) => {
    try {
      return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
    } catch {
      return zone;
    }
  };
  return a === b || canonical(a) === canonical(b);
}

/** The calendar day an instant falls on in `timeZone`. */
export function dayOf(instant: number | string, timeZone: string): CalendarDate {
  return toCalendarDate(fromAbsolute(toMs(instant), timeZone));
}

/** Midnight at the start of `day` in `timeZone`. */
export function startOfDayMs(day: CalendarDate, timeZone: string): number {
  return toZoned(day, timeZone).toDate().getTime();
}

/** A wall-clock time on `day` in `timeZone`, as an instant. */
export function atTime(day: CalendarDate, hour: number, minute: number, timeZone: string): number {
  return toZoned(new CalendarDateTime(day.year, day.month, day.day, hour, minute), timeZone).toDate().getTime();
}

/** Minutes since midnight on the wall clock in `timeZone`. */
export function wallMinutes(instant: number, timeZone: string): number {
  const zoned = fromAbsolute(instant, timeZone);
  return zoned.hour * 60 + zoned.minute;
}

/** Wall-clock date and time of an instant in `timeZone` (what the date fields edit). */
export function wallDateTime(instant: number | string, timeZone: string): CalendarDateTime {
  const zoned = fromAbsolute(toMs(instant), timeZone);
  return new CalendarDateTime(zoned.year, zoned.month, zoned.day, zoned.hour, zoned.minute);
}

/** A wall-clock date-time in `timeZone` back to an instant. */
export function instantOf(value: CalendarDateTime | CalendarDate, timeZone: string): number {
  return toZoned(value, timeZone).toDate().getTime();
}

const wallFormatters = new Map<string, Intl.DateTimeFormat>();

/** "yyyy-MM-ddTHH:mm:ss": the wall clock of an ISO instant in an IANA zone. */
export function wallTime(iso: string, timeZone: string): string {
  let formatter = wallFormatters.get(timeZone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      });
    } catch {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      });
    }
    wallFormatters.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(instantOfIso(iso)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export interface DayRange {
  start: CalendarDate;
  /** Exclusive. */
  end: CalendarDate;
}

/** Weeks the month grid needs for the month of `cursor` (5 or 6). */
export function monthWeeks(cursor: CalendarDate, firstDay: FirstDay = 'mon'): number {
  const first = startOfWeek(startOfMonth(cursor), 'en', firstDay);
  const last = startOfMonth(cursor).add({ months: 1 }).subtract({ days: 1 });
  return Math.ceil((last.compare(first) + 1) / 7);
}

/** The days a view shows around `cursor`. */
export function viewRange(view: ViewKind, cursor: CalendarDate, firstDay: FirstDay = 'mon'): DayRange {
  switch (view) {
    case 'day':
      return { start: cursor, end: cursor.add({ days: 1 }) };
    case 'week': {
      const start = startOfWeek(cursor, 'en', firstDay);
      return { start, end: start.add({ days: 7 }) };
    }
    case 'month': {
      const start = startOfWeek(startOfMonth(cursor), 'en', firstDay);
      return { start, end: start.add({ days: 7 * monthWeeks(cursor, firstDay) }) };
    }
    case 'agenda':
      return { start: cursor, end: cursor.add({ days: AGENDA_DAYS }) };
  }
}

export function rangeDays({ start, end }: DayRange): CalendarDate[] {
  const days: CalendarDate[] = [];
  for (let day = start; day.compare(end) < 0; day = day.add({ days: 1 })) days.push(day);
  return days;
}

/** The instants a range covers in `timeZone`: [start, end). */
export function rangeInstants(range: DayRange, timeZone: string): { start: Date; end: Date } {
  return { start: new Date(startOfDayMs(range.start, timeZone)), end: new Date(startOfDayMs(range.end, timeZone)) };
}

/** The previous or next range: a day, a week, a month or 30 days. */
export function stepCursor(view: ViewKind, cursor: CalendarDate, direction: 1 | -1): CalendarDate {
  switch (view) {
    case 'day': return cursor.add({ days: direction });
    case 'week': return cursor.add({ weeks: direction });
    case 'month': return cursor.add({ months: direction });
    case 'agenda': return cursor.add({ days: direction * AGENDA_DAYS });
  }
}

/** Where "New event" starts: the next full hour today, otherwise 09:00 on the day in view (one hour long). */
export function newEventStart(cursor: CalendarDate, now: number, timeZone: string): number {
  if (cursor.compare(dayOf(now, timeZone)) === 0) {
    const zoned = fromAbsolute(now, timeZone);
    return zoned.set({ minute: 0, second: 0, millisecond: 0 }).add({ hours: 1 }).toDate().getTime();
  }
  return atTime(cursor, 9, 0, timeZone);
}

export function parseDay(value: string | undefined): CalendarDate | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  try {
    return parseDate(value);
  } catch {
    return undefined;
  }
}

// ---------- placing occurrences ----------

export type Placed = Pick<EventOccurrence, 'start_time' | 'end_time' | 'is_all_day' | 'start_timezone' | 'end_timezone'>;

/**
 * The days an occurrence covers, [first, last] inclusive. An all-day event is a
 * run of dates in its own zone (an end at midnight is exclusive); a timed one
 * covers the days its instants fall on in `timeZone`, and one that ends exactly
 * at midnight does not reach the next day.
 */
export function coveredDays(event: Placed, timeZone: string): [CalendarDate, CalendarDate] {
  if (event.is_all_day) {
    const startWall = wallTime(event.start_time, event.start_timezone || 'UTC');
    const endWall = wallTime(event.end_time, event.end_timezone || event.start_timezone || 'UTC');
    const first = parseDate(startWall.slice(0, 10));
    let last = parseDate(endWall.slice(0, 10));
    if (last.compare(first) > 0 && endWall.slice(11) === '00:00:00') last = last.subtract({ days: 1 });
    return [first, last.compare(first) < 0 ? first : last];
  }
  const start = toMs(event.start_time);
  const end = toMs(event.end_time);
  return [dayOf(start, timeZone), dayOf(end > start ? end - 1 : start, timeZone)];
}

export function coversDay(event: Placed, day: CalendarDate, timeZone: string): boolean {
  const [first, last] = coveredDays(event, timeZone);
  return day.compare(first) >= 0 && day.compare(last) <= 0;
}

export function isMultiDay(event: Placed, timeZone: string): boolean {
  const [first, last] = coveredDays(event, timeZone);
  return last.compare(first) > 0;
}

/**
 * The week grid's all-day row holds all-day events and timed ones of a day or
 * longer. A shorter timed event that crosses midnight is drawn in the grid,
 * split at midnight.
 */
export function inAllDayRow(event: Placed): boolean {
  return event.is_all_day || toMs(event.end_time) - toMs(event.start_time) >= 24 * HOUR_MS;
}

/** All-day first, then by start. */
export function byStart(a: Placed, b: Placed): number {
  if (a.is_all_day !== b.is_all_day) return a.is_all_day ? -1 : 1;
  return toMs(a.start_time) - toMs(b.start_time);
}

/** One timed occurrence's part of one day, in wall-clock minutes (0 … 1440). */
export interface Segment<T extends Placed = EventOccurrence> {
  event: T;
  startMin: number;
  endMin: number;
  /** It started on an earlier day / goes on into the next. */
  fromBefore: boolean;
  intoAfter: boolean;
}

/** The parts of the timed (grid) events that fall on `day`. */
export function daySegments<T extends Placed>(events: T[], day: CalendarDate, timeZone: string): Segment<T>[] {
  const dayStart = startOfDayMs(day, timeZone);
  const dayEnd = startOfDayMs(day.add({ days: 1 }), timeZone);
  const segments: Segment<T>[] = [];
  for (const event of events) {
    if (inAllDayRow(event)) continue;
    const start = toMs(event.start_time);
    const end = Math.max(toMs(event.end_time), start);
    const zeroLength = end === start;
    if (start >= dayEnd || (zeroLength ? start < dayStart : end <= dayStart)) continue;
    const fromBefore = start < dayStart;
    const intoAfter = end > dayEnd;
    segments.push({
      event,
      startMin: fromBefore ? 0 : wallMinutes(start, timeZone),
      endMin: intoAfter || end === dayEnd ? DAY_MINUTES : wallMinutes(end, timeZone),
      fromBefore,
      intoAfter,
    });
  }
  return segments.sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
}

export interface Laned<T> {
  item: T;
  lane: number;
  lanes: number;
}

/**
 * Side-by-side lanes for overlapping blocks in one day column. A block is drawn
 * at least `minMinutes` tall, so that is how much room it takes.
 */
export function layoutLanes<T extends { startMin: number; endMin: number }>(items: T[], minMinutes = 24): Laned<T>[] {
  const sorted = [...items].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const out: Laned<T>[] = [];
  let cluster: Laned<T>[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    for (const entry of cluster) entry.lanes = laneEnds.length;
    out.push(...cluster);
    cluster = [];
    laneEnds = [];
  };
  for (const item of sorted) {
    const end = Math.max(item.endMin, item.startMin + minMinutes);
    if (item.startMin >= clusterEnd) flush();
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= item.startMin);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(end);
    } else laneEnds[lane] = end;
    cluster.push({ item, lane, lanes: 0 });
    clusterEnd = Math.max(clusterEnd, end);
  }
  flush();
  return out;
}

/** An all-day-row bar: the columns it spans (0-based, inclusive) and its row. */
export interface Bar<T extends Placed = EventOccurrence> {
  event: T;
  from: number;
  to: number;
  row: number;
  /** It goes on before the first column / after the last. */
  fromBefore: boolean;
  intoAfter: boolean;
}

/** Bars for the all-day row over `days`, packed into as few rows as fit. */
export function allDayBars<T extends Placed>(events: T[], days: CalendarDate[], timeZone: string): { bars: Bar<T>[]; rows: number } {
  if (!days.length) return { bars: [], rows: 0 };
  const first = days[0];
  const last = days[days.length - 1];
  const position = new Map(days.map((day, index) => [day.toString(), index]));
  const index = (day: CalendarDate) => (day.compare(first) < 0 ? 0 : day.compare(last) > 0 ? days.length - 1 : (position.get(day.toString()) ?? 0));
  const spans: Omit<Bar<T>, 'row'>[] = [];
  for (const event of events) {
    if (!inAllDayRow(event)) continue;
    const [a, b] = coveredDays(event, timeZone);
    if (b.compare(first) < 0 || a.compare(last) > 0) continue;
    spans.push({ event, from: index(a), to: index(b), fromBefore: a.compare(first) < 0, intoAfter: b.compare(last) > 0 });
  }
  spans.sort((x, y) => x.from - y.from || (y.to - y.from) - (x.to - x.from) || byStart(x.event, y.event));
  const rowEnds: number[] = [];
  const bars = spans.map((span) => {
    let row = rowEnds.findIndex((end) => end < span.from);
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(span.to);
    } else rowEnds[row] = span.to;
    return { ...span, row };
  });
  return { bars, rows: rowEnds.length };
}

const isBar = (event: Placed, timeZone: string) => event.is_all_day || isMultiDay(event, timeZone);

/** What a month cell lists: everything covering the day, bars (all-day or several days) first, then by start. */
export function dayItems<T extends Placed>(events: T[], day: CalendarDate, timeZone: string): T[] {
  return events
    .filter((event) => coversDay(event, day, timeZone))
    .sort((a, b) => {
      const aBar = isBar(a, timeZone);
      const bBar = isBar(b, timeZone);
      if (aBar !== bBar) return aBar ? -1 : 1;
      return toMs(a.start_time) - toMs(b.start_time);
    });
}

/**
 * One agenda section: a day, or a run of days when everything in it spans the
 * same days ("Monday 19 – Tuesday 20 October"). Each event is listed once, on the
 * first day it covers in the range.
 */
export interface AgendaGroup<T extends Placed = EventOccurrence> {
  first: CalendarDate;
  last: CalendarDate;
  items: T[];
}

export function agendaGroups<T extends Placed>(events: T[], range: DayRange, timeZone: string): AgendaGroup<T>[] {
  const lastDay = range.end.subtract({ days: 1 });
  const byDay = new Map<string, { day: CalendarDate; items: { event: T; last: CalendarDate }[] }>();
  for (const event of events) {
    const [a, b] = coveredDays(event, timeZone);
    if (b.compare(range.start) < 0 || a.compare(lastDay) > 0) continue;
    const day = a.compare(range.start) < 0 ? range.start : a;
    const last = b.compare(lastDay) > 0 ? lastDay : b;
    const key = day.toString();
    const group = byDay.get(key) ?? { day, items: [] };
    group.items.push({ event, last });
    byDay.set(key, group);
  }
  return [...byDay.values()]
    .sort((x, y) => x.day.compare(y.day))
    .map(({ day, items }) => {
      const sorted = items.sort((x, y) => byStart(x.event, y.event));
      const spanEnd = sorted[0].last;
      const sameSpan = spanEnd.compare(day) > 0 && sorted.every((item) => item.last.compare(spanEnd) === 0);
      return { first: day, last: sameSpan ? spanEnd : day, items: sorted.map((item) => item.event) };
    });
}

/** Stable key for one occurrence: a series repeats its event id. */
export function occurrenceKey(event: Pick<EventOccurrence, 'event_id' | 'recurrence_original_start' | 'start_time'>): string {
  return `${event.event_id}@${event.recurrence_original_start ?? event.start_time}`;
}

/** A wall-clock time as svc-calendar takes it: ISO 8601 with the zone's offset ("2026-10-09T10:00:00+07:00"). */
export function isoWithOffset(value: CalendarDateTime, timeZone: string): string {
  const ms = instantOf(value, timeZone);
  const offsetMin = Math.round((Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute) - ms) / 60_000);
  const sign = offsetMin < 0 ? '-' : '+';
  const abs = Math.abs(offsetMin);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.year}-${pad(value.month)}-${pad(value.day)}T${pad(value.hour)}:${pad(value.minute)}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** An instant as svc-calendar takes it, written in `timeZone`. */
export const isoAt = (instant: number, timeZone: string) => isoWithOffset(wallDateTime(instant, timeZone), timeZone);
