import { CalendarDateTime, parseDate } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import type { EventOccurrence } from '../platform/calendar';
import {
  agendaGroups, allDayBars, atTime, coveredDays, dayItems, daySegments, instantOfIso, isoAt, isoWithOffset, layoutLanes, monthWeeks,
  newEventStart, parseDay, rangeDays, stepCursor, viewRange, wallTime,
} from './time';

const HCM = 'Asia/Ho_Chi_Minh';
const day = (iso: string) => parseDate(iso);

function event(start: string, end: string, extra: Partial<EventOccurrence> = {}): EventOccurrence {
  return {
    calendar_id: 'cal', title: 'Event', description: null, location: null, status: 'confirmed', start_time: start, end_time: end,
    start_timezone: HCM, end_timezone: HCM, is_all_day: false, organizer_email: null, color: null, conference: null,
    recurrence_master_id: null, is_corrupted: false, corruption_reason: null, event_id: start + end, is_recurring: false, recurrence_original_start: null,
    ...extra,
  };
}

describe('view ranges', () => {
  it('starts weeks on Monday and ends them exclusive', () => {
    const range = viewRange('week', day('2026-10-09'));
    expect(range.start.toString()).toBe('2026-10-05');
    expect(range.end.toString()).toBe('2026-10-12');
    expect(rangeDays(range)).toHaveLength(7);
  });

  it('fills a month with whole weeks, five or six of them', () => {
    expect(monthWeeks(day('2026-10-09'))).toBe(5);
    expect(monthWeeks(day('2026-08-15'))).toBe(6);
    const range = viewRange('month', day('2026-10-09'));
    expect(range.start.toString()).toBe('2026-09-28');
    expect(range.end.toString()).toBe('2026-11-02');
  });

  it('shows 30 days in the agenda and one in the day view', () => {
    expect(rangeDays(viewRange('agenda', day('2026-10-09')))).toHaveLength(30);
    expect(rangeDays(viewRange('day', day('2026-10-09')))).toHaveLength(1);
  });

  it('steps by the size of the view', () => {
    const cursor = day('2026-10-09');
    expect(stepCursor('day', cursor, 1).toString()).toBe('2026-10-10');
    expect(stepCursor('week', cursor, -1).toString()).toBe('2026-10-02');
    expect(stepCursor('month', cursor, 1).toString()).toBe('2026-11-09');
    expect(stepCursor('agenda', cursor, 1).toString()).toBe('2026-11-08');
  });

  it('reads only real dates from the URL', () => {
    expect(parseDay('2026-10-09')?.toString()).toBe('2026-10-09');
    expect(parseDay('2026-13-40')).toBeUndefined();
    expect(parseDay('tomorrow')).toBeUndefined();
    expect(parseDay(undefined)).toBeUndefined();
  });
});

describe('time zones', () => {
  it('writes instants with the zone offset the service expects', () => {
    expect(isoAt(Date.parse('2026-10-09T02:00:00Z'), HCM)).toBe('2026-10-09T09:00:00+07:00');
    expect(isoAt(Date.parse('2026-07-01T12:00:00Z'), 'Europe/Berlin')).toBe('2026-07-01T14:00:00+02:00');
    expect(isoAt(Date.parse('2026-12-01T12:00:00Z'), 'Europe/Berlin')).toBe('2026-12-01T13:00:00+01:00');
    expect(isoWithOffset(new CalendarDateTime(2026, 10, 9, 9, 30), 'America/Los_Angeles')).toBe('2026-10-09T09:30:00-07:00');
  });

  it('reads the fractional seconds the service may add', () => {
    expect(instantOfIso('2026-10-09T09:00:00.123456789+07:00')).toBe(Date.parse('2026-10-09T02:00:00.123Z'));
    expect(wallTime('2026-10-09T09:00:00+07:00', 'UTC')).toBe('2026-10-09T02:00:00');
  });

  it('starts a new event on the next hour today and at 09:00 on another day', () => {
    const now = Date.parse('2026-10-09T03:42:00Z'); // 10:42 in Ho Chi Minh City
    expect(newEventStart(day('2026-10-09'), now, HCM)).toBe(atTime(day('2026-10-09'), 11, 0, HCM));
    expect(newEventStart(day('2026-10-12'), now, HCM)).toBe(atTime(day('2026-10-12'), 9, 0, HCM));
  });
});

describe('placing events', () => {
  it('treats an all-day end at midnight as exclusive', () => {
    const offsite = event('2026-10-07T00:00:00+07:00', '2026-10-09T00:00:00+07:00', { is_all_day: true });
    const [first, last] = coveredDays(offsite, HCM);
    expect([first.toString(), last.toString()]).toEqual(['2026-10-07', '2026-10-08']);
  });

  it('keeps an all-day event on its own dates whatever zone is shown', () => {
    const holiday = event('2026-10-16T00:00:00+07:00', '2026-10-17T00:00:00+07:00', { is_all_day: true });
    expect(coveredDays(holiday, 'America/Los_Angeles').map(String)).toEqual(['2026-10-16', '2026-10-16']);
  });

  it('covers both days of an evening event and not the next day of one ending at midnight', () => {
    const migration = event('2026-10-19T22:00:00+07:00', '2026-10-20T02:00:00+07:00');
    expect(coveredDays(migration, HCM).map(String)).toEqual(['2026-10-19', '2026-10-20']);
    const evening = event('2026-10-19T22:00:00+07:00', '2026-10-20T00:00:00+07:00');
    expect(coveredDays(evening, HCM).map(String)).toEqual(['2026-10-19', '2026-10-19']);
  });

  it('splits an event that crosses midnight into one block per day', () => {
    const migration = event('2026-10-19T22:00:00+07:00', '2026-10-20T02:00:00+07:00');
    const [monday] = daySegments([migration], day('2026-10-19'), HCM);
    const [tuesday] = daySegments([migration], day('2026-10-20'), HCM);
    expect([monday.startMin, monday.endMin, monday.intoAfter]).toEqual([22 * 60, 24 * 60, true]);
    expect([tuesday.startMin, tuesday.endMin, tuesday.fromBefore]).toEqual([0, 2 * 60, true]);
  });

  it('puts overlapping events in lanes and gives a lone event the whole width', () => {
    const laid = layoutLanes([
      { startMin: 660, endMin: 720 }, { startMin: 690, endMin: 750 }, { startMin: 900, endMin: 960 },
    ]);
    expect(laid.map(({ lane, lanes }) => [lane, lanes])).toEqual([[0, 2], [1, 2], [0, 1]]);
  });

  it('packs all-day bars into rows and clips them to the week', () => {
    const days = rangeDays(viewRange('week', day('2026-10-09')));
    const a = event('2026-10-07T00:00:00+07:00', '2026-10-09T00:00:00+07:00', { is_all_day: true, title: 'Offsite prep' });
    const b = event('2026-10-08T00:00:00+07:00', '2026-10-09T00:00:00+07:00', { is_all_day: true, title: 'Overlap' });
    const c = event('2026-10-04T00:00:00+07:00', '2026-10-06T00:00:00+07:00', { is_all_day: true, title: 'Started before' });
    const { bars, rows } = allDayBars([a, b, c], days, HCM);
    expect(rows).toBe(2);
    const byTitle = Object.fromEntries(bars.map((bar) => [bar.event.title, bar]));
    expect([byTitle['Offsite prep'].from, byTitle['Offsite prep'].to]).toEqual([2, 3]);
    expect(byTitle.Overlap.row).not.toBe(byTitle['Offsite prep'].row);
    expect([byTitle['Started before'].from, byTitle['Started before'].fromBefore]).toEqual([0, true]);
  });

  it('lists a month cell with bars first, then timed events by start', () => {
    const timed = event('2026-10-08T09:00:00+07:00', '2026-10-08T09:15:00+07:00', { title: 'Standup' });
    const bar = event('2026-10-07T00:00:00+07:00', '2026-10-09T00:00:00+07:00', { is_all_day: true, title: 'Offsite prep' });
    const late = event('2026-10-08T15:00:00+07:00', '2026-10-08T16:00:00+07:00', { title: 'Review' });
    expect(dayItems([late, timed, bar], day('2026-10-08'), HCM).map((item) => item.title)).toEqual(['Offsite prep', 'Standup', 'Review']);
  });

  it('groups agenda days that share one span and lists an event once', () => {
    const range = viewRange('agenda', day('2026-10-09'));
    const migration = event('2026-10-19T22:00:00+07:00', '2026-10-20T02:00:00+07:00', { title: 'Data migration window' });
    const standup = event('2026-10-12T09:00:00+07:00', '2026-10-12T09:15:00+07:00', { title: 'Standup' });
    const groups = agendaGroups([migration, standup], range, HCM);
    expect(groups.map((group) => [group.first.toString(), group.last.toString(), group.items.length])).toEqual([
      ['2026-10-12', '2026-10-12', 1],
      ['2026-10-19', '2026-10-20', 1],
    ]);
  });
});
