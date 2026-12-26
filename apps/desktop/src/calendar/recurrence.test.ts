import { CalendarDate } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import { NO_RECURRENCE, parseRule, recurrenceOf, ruleFor, type Recurrence } from './recurrence';

const HCM = 'Asia/Ho_Chi_Minh';
const friday = new CalendarDate(2026, 10, 9);
const rule = (patch: Partial<Recurrence>) => ruleFor({ ...NO_RECURRENCE, ...patch }, friday, HCM);

describe('repeat rules', () => {
  it('writes nothing for an event that does not repeat', () => {
    expect(rule({ frequency: 'NONE' })).toBeNull();
  });

  it('writes the simple choices', () => {
    expect(rule({ frequency: 'DAILY' })).toBe('FREQ=DAILY');
    expect(rule({ frequency: 'WEEKDAYS' })).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    expect(rule({ frequency: 'WEEKLY' })).toBe('FREQ=WEEKLY;BYDAY=FR');
    expect(rule({ frequency: 'MONTHLY' })).toBe('FREQ=MONTHLY');
    expect(rule({ frequency: 'YEARLY' })).toBe('FREQ=YEARLY');
  });

  it('writes a custom rule with its interval and days in week order', () => {
    expect(rule({ frequency: 'CUSTOM', customUnit: 'WEEKLY', interval: 2, byDay: ['FR', 'MO', 'WE'] })).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR');
    expect(rule({ frequency: 'CUSTOM', customUnit: 'WEEKLY', interval: 1, byDay: [] })).toBe('FREQ=WEEKLY;BYDAY=FR');
    expect(rule({ frequency: 'CUSTOM', customUnit: 'DAILY', interval: 3 })).toBe('FREQ=DAILY;INTERVAL=3');
  });

  it('ends after a count or on the end of a day in the event zone', () => {
    expect(rule({ frequency: 'DAILY', end: 'COUNT', count: 5 })).toBe('FREQ=DAILY;COUNT=5');
    // 23:59:59 on 16 October in Ho Chi Minh City (+07:00) is 16:59:59 UTC.
    expect(rule({ frequency: 'DAILY', end: 'UNTIL', until: '2026-10-16' })).toBe('FREQ=DAILY;UNTIL=20261016T165959Z');
    expect(ruleFor({ ...NO_RECURRENCE, frequency: 'DAILY', end: 'UNTIL', until: '2026-10-16' }, friday, 'America/Los_Angeles')).toBe('FREQ=DAILY;UNTIL=20261017T065959Z');
  });
});

describe('reading a rule back', () => {
  it('recognises the choices it writes', () => {
    expect(parseRule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR').frequency).toBe('WEEKDAYS');
    expect(parseRule('FREQ=WEEKLY;BYDAY=FR').frequency).toBe('WEEKLY');
    expect(parseRule('FREQ=DAILY').frequency).toBe('DAILY');
    expect(parseRule('FREQ=MONTHLY').frequency).toBe('MONTHLY');
  });

  it('shows anything else as custom, keeping its parts', () => {
    const parsed = parseRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=8');
    expect(parsed).toMatchObject({ frequency: 'CUSTOM', customUnit: 'WEEKLY', interval: 2, byDay: ['MO', 'WE'], end: 'COUNT', count: 8 });
    expect(parseRule('FREQ=MONTHLY;BYMONTHDAY=15').frequency).toBe('CUSTOM');
  });

  it('turns an UNTIL stamp back into the last day in the event zone', () => {
    expect(recurrenceOf('FREQ=DAILY;UNTIL=20261016T165959Z', HCM)).toMatchObject({ frequency: 'DAILY', end: 'UNTIL', until: '2026-10-16' });
  });

  it('reads no rule as no repeat', () => {
    expect(parseRule(null)).toEqual(NO_RECURRENCE);
    expect(parseRule('')).toEqual(NO_RECURRENCE);
  });
});
