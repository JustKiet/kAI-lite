/**
 * Repeat choices and the RRULE they become. svc-calendar expands a series from its rule in the event's own zone
 * (rrule-go), so a rule is built for that zone; UNTIL is the end of the last day, as a UTC stamp.
 */
import { CalendarDate, getDayOfWeek } from '@internationalized/date';
import { dayOf, instantOf } from './time';

export type Frequency = 'NONE' | 'DAILY' | 'WEEKDAYS' | 'WEEKLY' | 'MONTHLY' | 'YEARLY' | 'CUSTOM';
export const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type RepeatUnit = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export const UNITS: readonly RepeatUnit[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

export interface Recurrence {
  frequency: Frequency;
  /** CUSTOM only. */
  interval: number;
  customUnit: RepeatUnit;
  byDay: Weekday[];
  end: 'NEVER' | 'COUNT' | 'UNTIL';
  count: number;
  /** yyyy-mm-dd, in the event's zone. */
  until: string;
}

export const NO_RECURRENCE: Recurrence = { frequency: 'NONE', interval: 1, customUnit: 'WEEKLY', byDay: [], end: 'NEVER', count: 10, until: '' };

/** The ISO-weekday code ("MO" … "SU") of a day. */
export const weekdayCode = (day: CalendarDate): Weekday => WEEKDAYS[getDayOfWeek(day, 'en', 'mon')];

/** UNTIL as the end of that day in `timeZone`, written in UTC. */
function untilStamp(day: string, timeZone: string): string {
  const [year, month, date] = day.split('-').map(Number);
  const end = instantOf(new CalendarDate(year, month, date).add({ days: 1 }), timeZone) - 1000;
  return new Date(end).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** The RRULE for a recurrence that starts on `startDay`, or null for "does not repeat". */
export function ruleFor(recurrence: Recurrence, startDay: CalendarDate, timeZone: string): string | null {
  if (recurrence.frequency === 'NONE') return null;
  const parts: string[] = [];
  if (recurrence.frequency === 'WEEKDAYS') parts.push('FREQ=WEEKLY', 'BYDAY=MO,TU,WE,TH,FR');
  else if (recurrence.frequency === 'WEEKLY') parts.push('FREQ=WEEKLY', `BYDAY=${weekdayCode(startDay)}`);
  else if (recurrence.frequency === 'CUSTOM') {
    parts.push(`FREQ=${recurrence.customUnit}`);
    if (recurrence.interval > 1) parts.push(`INTERVAL=${recurrence.interval}`);
    if (recurrence.customUnit === 'WEEKLY') {
      const days = recurrence.byDay.length ? WEEKDAYS.filter((day) => recurrence.byDay.includes(day)) : [weekdayCode(startDay)];
      parts.push(`BYDAY=${days.join(',')}`);
    }
  } else parts.push(`FREQ=${recurrence.frequency}`);
  if (recurrence.end === 'COUNT' && recurrence.count > 0) parts.push(`COUNT=${recurrence.count}`);
  if (recurrence.end === 'UNTIL' && recurrence.until) parts.push(`UNTIL=${untilStamp(recurrence.until, timeZone)}`);
  return parts.join(';');
}

/** Best-effort reverse of `ruleFor`, for editing an existing series. */
export function parseRule(rule: string | null | undefined): Recurrence {
  if (!rule) return NO_RECURRENCE;
  const pairs = Object.fromEntries(rule.split(';').map((part) => part.split('=') as [string, string]));
  const frequency = pairs.FREQ as RepeatUnit | undefined;
  const interval = Math.max(Number(pairs.INTERVAL ?? 1) || 1, 1);
  const byDay = (pairs.BYDAY?.split(',') ?? []).filter((day): day is Weekday => (WEEKDAYS as readonly string[]).includes(day));
  const end: Recurrence['end'] = pairs.COUNT ? 'COUNT' : pairs.UNTIL ? 'UNTIL' : 'NEVER';
  const base: Recurrence = {
    ...NO_RECURRENCE, interval, customUnit: frequency && UNITS.includes(frequency) ? frequency : 'WEEKLY', byDay, end, count: Number(pairs.COUNT ?? 10) || 10,
  };
  if (frequency === 'WEEKLY' && interval === 1 && pairs.BYDAY === 'MO,TU,WE,TH,FR') return { ...base, frequency: 'WEEKDAYS' };
  if (interval === 1 && frequency === 'WEEKLY' && byDay.length === 1) return { ...base, frequency: 'WEEKLY' };
  if (interval === 1 && (frequency === 'DAILY' || frequency === 'MONTHLY' || frequency === 'YEARLY') && !pairs.BYDAY && !pairs.BYMONTHDAY) {
    return { ...base, frequency };
  }
  return { ...base, frequency: 'CUSTOM' };
}

/** A series' rule as the editor's choices; an UNTIL stamp becomes its date in `timeZone`. */
export function recurrenceOf(rule: string | null | undefined, timeZone: string): Recurrence {
  const parsed = parseRule(rule);
  const stamp = /UNTIL=(\d{8}T\d{6}Z)/.exec(rule ?? '')?.[1];
  if (!stamp) return parsed;
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  return { ...parsed, until: dayOf(iso, timeZone).toString() };
}
