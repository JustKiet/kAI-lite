import type { CalendarDate } from '@internationalized/date';
import { Card } from '@astryxdesign/core/Card';
import { DateInput } from '@astryxdesign/core/DateInput';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { ToggleButton, ToggleButtonGroup } from '@astryxdesign/core/ToggleButton';
import { useMemo } from 'react';
import type { ISODateString } from '@astryxdesign/core/Calendar';
import { useCalendarSettings } from '../settings/account';
import { isoDate } from './DateTimeField';
import { NO_RECURRENCE, UNITS, WEEKDAYS, weekdayCode, type Frequency, type Recurrence, type Weekday } from './recurrence';
import { useText } from './text';

const FREQUENCIES: readonly Frequency[] = ['NONE', 'DAILY', 'WEEKDAYS', 'WEEKLY', 'MONTHLY', 'YEARLY', 'CUSTOM'];

/** Day names in Monday-first order, as letters and in full, for the viewer's language. */
function useWeekdayNames(locale: string) {
  return useMemo(() => {
    const narrow = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
    const long = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
    // 1 January 2024 was a Monday.
    const days = WEEKDAYS.map((_, index) => new Date(Date.UTC(2024, 0, 1 + index)));
    return { narrow: days.map((day) => narrow.format(day)), long: days.map((day) => long.format(day)) };
  }, [locale]);
}

/**
 * "Repeat": the choice, then for a repeating event the rest in a card: for Custom, "Every [n] unit" and the weekday
 * buttons; then how it ends.
 */
export function RepeatEditor({ value, onChange, start, locale }: {
  value: Recurrence;
  onChange: (next: Recurrence) => void;
  /** The event's first day: names the weekly, monthly and yearly choices. */
  start: CalendarDate;
  locale: string;
}) {
  const t = useText();
  const { firstDay } = useCalendarSettings();
  const names = useWeekdayNames(locale);
  const set = (patch: Partial<Recurrence>) => onChange({ ...value, ...patch });
  const index = WEEKDAYS.indexOf(weekdayCode(start));
  const weekday = names.long[index];
  const monthDay = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(start.year, start.month - 1, start.day));

  const labels: Record<Frequency, string> = {
    NONE: t('ev.repeat.none'),
    DAILY: t('ev.repeat.daily'),
    WEEKDAYS: t('ev.repeat.weekdays'),
    WEEKLY: t('ev.repeat.weekly', { weekday }),
    MONTHLY: t('ev.repeat.monthly', { day: start.day }),
    YEARLY: t('ev.repeat.yearly', { date: monthDay }),
    CUSTOM: t('ev.repeat.custom'),
  };
  const options = FREQUENCIES.map((frequency) => ({ value: frequency, label: labels[frequency] }));
  const unitOptions = UNITS.map((unit) => ({ value: unit, label: t(`ev.unit.${unit}`, { count: value.interval }) }));
  const customWeekly = value.frequency === 'CUSTOM' && value.customUnit === 'WEEKLY';

  return (
    <VStack gap={3}>
      <Selector
        label={t('ev.repeat')}
        options={options}
        value={value.frequency}
        onChange={(frequency) => {
          if (frequency) set({ frequency: frequency as Frequency, byDay: value.byDay.length ? value.byDay : [weekdayCode(start)] });
        }}
      />
      {value.frequency !== 'NONE' && (
        <Card variant="muted" padding={3}>
          <VStack gap={4}>
            {value.frequency === 'CUSTOM' && (
              <HStack gap={2} vAlign="center">
                <Text aria-hidden="true">{t('ev.every')}</Text>
                <NumberInput
                  label={t('ev.interval')}
                  isLabelHidden
                  isIntegerOnly
                  min={1}
                  max={99}
                  width="calc(var(--spacing-12) * 1.5)"
                  value={value.interval}
                  onChange={(interval) => set({ interval })}
                />
                <StackItem size="fill">
                  <Selector
                    label={t('ev.unit')}
                    isLabelHidden
                    options={unitOptions}
                    value={value.customUnit}
                    onChange={(customUnit) => { if (customUnit) set({ customUnit: customUnit as Recurrence['customUnit'] }); }}
                  />
                </StackItem>
              </HStack>
            )}
            {customWeekly && (
              <VStack gap={1}>
                <ToggleButtonGroup
                  label={t('ev.days')}
                  type="multiple"
                  size="sm"
                  value={value.byDay}
                  onChange={(next) => set({ byDay: WEEKDAYS.filter((day) => (next as string[]).includes(day)) as Weekday[] })}
                >
                  {WEEKDAYS.map((day, position) => (
                    <ToggleButton key={day} value={day} label={names.long[position]}>{names.narrow[position]}</ToggleButton>
                  ))}
                </ToggleButtonGroup>
                {value.byDay.length === 0 && <Text type="supporting" color="secondary">{t('ev.noDay', { weekday })}</Text>}
              </VStack>
            )}
            <RadioList label={t('ev.ends.label')} value={value.end} onChange={(end) => set({ end: end as Recurrence['end'] })}>
              <RadioListItem value="NEVER" label={t('ev.ends.never')} />
              <RadioListItem value="COUNT" label={t('ev.ends.count', { count: value.count })} />
              <RadioListItem value="UNTIL" label={t('ev.ends.until')} />
            </RadioList>
            {value.end === 'COUNT' && (
              <HStack gap={2} vAlign="center">
                <NumberInput
                  label={t('ev.times')}
                  isIntegerOnly
                  min={1}
                  max={999}
                  width="calc(var(--spacing-12) * 2.5)"
                  value={value.count}
                  onChange={(count) => set({ count })}
                />
              </HStack>
            )}
            {value.end === 'UNTIL' && (
              <DateInput
                label={t('ev.lastDate')}
                value={value.until ? (value.until as ISODateString) : undefined}
                min={isoDate(start)}
                weekStartsOn={firstDay}
                onChange={(day) => set({ until: day ?? '' })}
              />
            )}
          </VStack>
        </Card>
      )}
    </VStack>
  );
}

export { NO_RECURRENCE };
