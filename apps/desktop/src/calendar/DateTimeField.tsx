import { CalendarDateTime, parseDate, parseDateTime, type CalendarDate } from '@internationalized/date';
import type { ISODateString } from '@astryxdesign/core/Calendar';
import { DateInput } from '@astryxdesign/core/DateInput';
import { DateTimeInput, type ISODateTimeString } from '@astryxdesign/core/DateTimeInput';
import { useCalendarSettings } from '../settings/account';

/** `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM`: the strings Astryx's date fields speak. */
export const isoDate = (value: { toString(): string }) => value.toString().slice(0, 10) as ISODateString;
const dateTimeOf = (value: CalendarDateTime) => value.toString().slice(0, 16) as ISODateTimeString;

function fromDate(iso: string): CalendarDateTime {
  const day = parseDate(iso);
  return new CalendarDateTime(day.year, day.month, day.day);
}

/**
 * A date (`granularity="day"`) or a date with a time (the account's 12 or 24 hour clock) as an Astryx field. The draft keeps
 * `CalendarDateTime` values; the field's own ISO strings are converted here, so the editor's logic does not change.
 */
export function DateTimeField({ label, value, onChange, granularity, error, minValue }: {
  label: string;
  value: CalendarDateTime | null;
  onChange: (value: CalendarDateTime | null) => void;
  granularity: 'day' | 'minute';
  error?: string;
  minValue?: CalendarDate;
}) {
  const { hourCycle, firstDay } = useCalendarSettings();
  const status = error ? { type: 'error' as const, message: error } : undefined;
  if (granularity === 'day') {
    return (
      <DateInput
        label={label}
        value={value ? isoDate(value) : undefined}
        min={minValue ? isoDate(minValue) : undefined}
        weekStartsOn={firstDay}
        status={status}
        onChange={(iso) => onChange(iso ? fromDate(iso) : null)}
      />
    );
  }
  return (
    <DateTimeInput
      label={label}
      value={value ? dateTimeOf(value) : undefined}
      hourFormat={hourCycle === 'h12' ? '12h' : '24h'}
      // A list of quarter hours to pick from; any other minute can still be typed.
      timeOptionInterval={15}
      weekStartsOn={firstDay}
      status={status}
      onChange={(iso) => onChange(iso ? parseDateTime(iso) : null)}
    />
  );
}
