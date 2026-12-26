import { parseDate } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import { createFormat, dateLocale, displayZone, zoneOffset } from './format';
import { viewRange } from './time';

const HCM = 'Asia/Ho_Chi_Minh';
const friday = parseDate('2026-10-09');
/** Intl puts thin or no-break spaces around the dash depending on the ICU version. */
const plain = (text: string) => text.replace(/\s+/g, ' ');

describe('dates', () => {
  it('writes English day first, and Vietnamese with its own tags', () => {
    expect(dateLocale('en')).toBe('en-GB');
    expect(dateLocale('vi')).toBe('vi-VN');
    expect(plain(createFormat('en', HCM).dayLong(friday))).toBe('Friday 9 October');
  });

  it('shows 24-hour times in the viewer zone', () => {
    const format = createFormat('en', HCM);
    const start = Date.parse('2026-10-09T09:00:00+07:00');
    expect(format.time(start)).toBe('09:00');
    expect(plain(format.timeRange(start, start + 90 * 60_000))).toBe('09:00 – 10:30');
    expect(createFormat('en', 'Europe/Berlin').time(start)).toBe('04:00');
  });
});

describe('titles', () => {
  const title = (locale: string, view: Parameters<ReturnType<typeof createFormat>['rangeTitle']>[0], narrow = false) =>
    plain(createFormat(locale, HCM).rangeTitle(view, viewRange(view, friday), friday, narrow));

  it('names the week by its first and last day', () => {
    expect(title('en', 'week')).toBe('5 – 11 October 2026');
    expect(title('en', 'week', true)).toBe('5 – 11 Oct');
  });

  it('names a month, and Vietnamese titles start with a capital', () => {
    expect(title('en', 'month')).toBe('October 2026');
    expect(title('vi', 'month')).toBe('Tháng 10 năm 2026');
    expect(plain(createFormat('vi', HCM).monthYear(friday))).toBe('Tháng 10 năm 2026');
  });

  it('keeps the year out of a day title for the current year only', () => {
    expect(title('en', 'day')).toMatch(/^(Friday 9 October)( 2026)?$/);
  });
});

describe('time zones', () => {
  it('shows the offset next to the zone name', () => {
    expect(zoneOffset(HCM, 'en', Date.parse('2026-10-09T00:00:00Z'))).toBe('GMT+7');
    expect(zoneOffset('Europe/Berlin', 'en', Date.parse('2026-10-09T00:00:00Z'))).toBe('GMT+2');
    expect(zoneOffset('Europe/Berlin', 'en', Date.parse('2026-12-09T00:00:00Z'))).toBe('GMT+1');
  });

  it('shows the current name of a zone the platform still reports by its old one', () => {
    expect(displayZone('Asia/Saigon')).toBe('Asia/Ho_Chi_Minh');
    expect(displayZone('Europe/Berlin')).toBe('Europe/Berlin');
  });
});
