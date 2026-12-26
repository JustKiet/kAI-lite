import type { CalendarDate } from '@internationalized/date';
import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import { useCalendarSettings } from '../settings/account';
import { dayOf, startOfDayMs, type DayRange, type ViewKind } from './time';

/** The boards write dates day first ("5 – 11 October 2026"), so English uses en-GB. */
export const dateLocale = (locale: string) => (locale.startsWith('vi') ? 'vi-VN' : 'en-GB');

const cache = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string, timeZone: string, options: Intl.DateTimeFormatOptions) {
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`;
  let value = cache.get(key);
  if (!value) {
    value = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    cache.set(key, value);
  }
  return value;
}

/**
 * Browsers report some zones by an older IANA name ("Asia/Saigon"); people know the current one. Display only:
 * calculations keep using the zone the browser gave.
 */
const CURRENT_NAMES: Record<string, string> = {
  'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Dacca': 'Asia/Dhaka', 'Asia/Thimbu': 'Asia/Thimphu', 'Asia/Macao': 'Asia/Macau', 'Asia/Ulan_Bator': 'Asia/Ulaanbaatar',
  'Atlantic/Faeroe': 'Atlantic/Faroe', 'Europe/Kiev': 'Europe/Kyiv', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
};
export const displayZone = (zone: string) => CURRENT_NAMES[zone] ?? zone;

/** "GMT+7" for a zone at an instant. */
export function zoneOffset(timeZone: string, locale: string, at = Date.now()) {
  const part = formatter(dateLocale(locale), timeZone, { timeZoneName: 'shortOffset' }).formatToParts(at)
    .find((item) => item.type === 'timeZoneName');
  return part?.value ?? timeZone;
}

export interface Format {
  /** The BCP 47 tag dates are written in. */
  locale: string;
  timeZone: string;
  /** "09:00": a 24-hour clock, as the boards show; "9:00 am" when the account chose a 12-hour clock. */
  time: (instant: number) => string;
  /** "09:00 – 09:15" */
  timeRange: (start: number, end: number) => string;
  /** "07:00" */
  hour: (hour: number) => string;
  weekdayShort: (day: CalendarDate) => string;
  /** "Friday 9 October" */
  dayLong: (day: CalendarDate) => string;
  /** "Fri 9 Oct" */
  dayShort: (day: CalendarDate) => string;
  /** "Mon 22:00" */
  weekdayTime: (instant: number) => string;
  monthYear: (day: CalendarDate) => string;
  rangeTitle: (view: ViewKind, range: DayRange, cursor: CalendarDate, narrow: boolean) => string;
  /** "Asia/Ho_Chi_Minh · GMT+7" */
  zoneLabel: (zone: string) => string;
  zoneOffset: (zone: string) => string;
  /** "Monday 19 – Tuesday 20 October", or "Monday 12 October" for one day. */
  agendaDays: (first: CalendarDate, last: CalendarDate) => string;
}

export function createFormat(locale: string, timeZone: string, hourCycle: 'h12' | 'h23' = 'h23'): Format {
  const tag = dateLocale(locale);
  const plain = (options: Intl.DateTimeFormatOptions) => formatter(tag, timeZone, options);
  const clockOptions: Intl.DateTimeFormatOptions = hourCycle === 'h12'
    ? { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' }
    : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const clock = plain(clockOptions);
  /** An instant well inside `day`, so formatting it in `timeZone` names that day even across DST changes. */
  const midday = (day: CalendarDate) => startOfDayMs(day, timeZone) + 6 * 3_600_000;
  const thisYear = () => dayOf(Date.now(), timeZone).year;
  /** Vietnamese month names are lower case ("tháng 10 năm 2026"): a title starts with a capital. */
  const capital = (text: string) => text.charAt(0).toLocaleUpperCase(tag) + text.slice(1);

  const rangeTitle: Format['rangeTitle'] = (view, range, cursor, narrow) => {
    const first = midday(range.start);
    const last = midday(range.end.subtract({ days: 1 }));
    switch (view) {
      case 'day':
        return plain({
          weekday: narrow ? 'short' : 'long', day: 'numeric', month: narrow ? 'short' : 'long',
          ...(range.start.year === thisYear() ? {} : { year: 'numeric' }),
        }).format(first);
      case 'week':
        return plain(narrow ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'long', year: 'numeric' }).formatRange(first, last);
      case 'month':
        return plain({ month: 'long', year: 'numeric' }).format(midday(cursor));
      case 'agenda': {
        const sameYear = range.start.year === range.end.subtract({ days: 1 }).year && range.start.year === thisYear();
        return plain({ day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).formatRange(first, last);
      }
    }
  };

  return {
    locale: tag,
    timeZone,
    time: (instant) => clock.format(instant),
    timeRange: (start, end) => `${clock.format(start)} – ${clock.format(end)}`,
    hour: (hour) => hourCycle === 'h12'
      ? formatter(tag, 'UTC', { hour: 'numeric', hourCycle: 'h12' }).format(Date.UTC(2000, 0, 1, hour))
      : `${String(hour).padStart(2, '0')}:00`,
    weekdayShort: (day) => plain({ weekday: 'short' }).format(midday(day)),
    dayLong: (day) => plain({ weekday: 'long', day: 'numeric', month: 'long' }).format(midday(day)),
    dayShort: (day) => plain({ weekday: 'short', day: 'numeric', month: 'short' }).format(midday(day)),
    weekdayTime: (instant) => plain({ weekday: 'short', ...clockOptions }).format(instant),
    monthYear: (day) => capital(plain({ month: 'long', year: 'numeric' }).format(midday(day))),
    rangeTitle: (view, range, cursor, narrow) => capital(rangeTitle(view, range, cursor, narrow)),
    zoneLabel: (zone) => `${displayZone(zone)} · ${zoneOffset(zone, locale)}`,
    zoneOffset: (zone) => zoneOffset(zone, locale),
    agendaDays: (first, last) => {
      const long = plain({ weekday: 'long', day: 'numeric', month: 'long' });
      if (first.compare(last) === 0) return long.format(midday(first));
      return `${plain({ weekday: 'long', day: 'numeric' }).format(midday(first))} – ${long.format(midday(last))}`;
    },
  };
}

export function useFormat(timeZone: string): Format {
  const { locale } = useIntl();
  const { hourCycle } = useCalendarSettings();
  return useMemo(() => createFormat(locale, timeZone, hourCycle), [locale, timeZone, hourCycle]);
}
