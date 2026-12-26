import { parseDate } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import { createFormat } from '../calendar/format';
import { monthWeeks, viewRange } from '../calendar/time';
import { firstDayOf } from './account';

/** Intl puts thin or no-break spaces before "pm" depending on the ICU version. */
const plain = (text: string) => text.replace(/\s+/g, ' ');

const HCM = 'Asia/Ho_Chi_Minh';
const friday = parseDate('2026-10-09');
const afternoon = Date.parse('2026-10-09T14:30:00+07:00');

describe('the account clock in the calendar', () => {
  it('keeps the 24-hour boards unless the account chose 12 hours', () => {
    expect(createFormat('en', HCM).time(afternoon)).toBe('14:30');
    expect(createFormat('en', HCM, 'h23').time(afternoon)).toBe('14:30');
    expect(createFormat('en', HCM).hour(7)).toBe('07:00');
  });

  it('writes 12-hour times, ranges, hour labels and weekday times in English', () => {
    const format = createFormat('en', HCM, 'h12');
    expect(plain(format.time(afternoon))).toBe('2:30 pm');
    expect(plain(format.time(Date.parse('2026-10-09T09:05:00+07:00')))).toBe('9:05 am');
    expect(plain(format.timeRange(afternoon, afternoon + 90 * 60_000))).toBe('2:30 pm – 4:00 pm');
    expect(plain(format.hour(13))).toBe('1 pm');
    expect(plain(format.hour(0))).toBe('12 am');
    expect(plain(format.weekdayTime(afternoon))).toMatch(/^Fri,? 2:30 pm$/);
  });

  it('writes 12-hour times in Vietnamese with its own day-part marks', () => {
    expect(plain(createFormat('vi', HCM, 'h12').time(afternoon))).toBe('2:30 CH');
    expect(plain(createFormat('vi', HCM, 'h12').time(Date.parse('2026-10-09T09:05:00+07:00')))).toBe('9:05 SA');
  });

  it('still shows the time in the zone asked for', () => {
    expect(plain(createFormat('en', 'Europe/Berlin', 'h12').time(afternoon))).toBe('9:30 am');
  });
});

describe('the account week start in the calendar', () => {
  it('starts weeks on Monday unless told otherwise', () => {
    expect(viewRange('week', friday).start.toString()).toBe('2026-10-05');
    expect(viewRange('week', friday, 'mon').start.toString()).toBe('2026-10-05');
  });

  it('starts the week view on Sunday or Saturday when the account says so', () => {
    expect(viewRange('week', friday, firstDayOf(7)).start.toString()).toBe('2026-10-04');
    expect(viewRange('week', friday, firstDayOf(6)).start.toString()).toBe('2026-10-03');
    const week = viewRange('week', friday, 'sun');
    expect(week.end.toString()).toBe('2026-10-11');
  });

  it('lays the month grid out from the chosen first day', () => {
    // 1 October 2026 is a Thursday: a Sunday-first grid starts on 27 September, a Monday-first one on 28 September.
    expect(viewRange('month', friday, 'sun').start.toString()).toBe('2026-09-27');
    expect(viewRange('month', friday, 'mon').start.toString()).toBe('2026-09-28');
    expect(viewRange('month', friday).start.toString()).toBe('2026-09-28');
  });

  it('counts the weeks a month needs from the first day chosen', () => {
    // August 2026 starts on a Saturday: six rows when weeks start on Monday, five when they start on Saturday.
    const august = parseDate('2026-08-15');
    expect(monthWeeks(august)).toBe(6);
    expect(monthWeeks(august, 'mon')).toBe(6);
    expect(monthWeeks(august, 'sat')).toBe(5);
    const range = viewRange('month', august, 'sat');
    expect(range.start.toString()).toBe('2026-08-01');
    expect(range.end.toString()).toBe('2026-09-05');
  });

  it('leaves the other views alone', () => {
    expect(viewRange('day', friday, 'sun').start.toString()).toBe('2026-10-09');
  });
});
