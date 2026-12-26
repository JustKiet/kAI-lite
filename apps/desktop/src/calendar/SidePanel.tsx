import { parseDate, type CalendarDate } from '@internationalized/date';
import { Button } from '@astryxdesign/core/Button';
import { Calendar as MiniCalendar, type ISODateString } from '@astryxdesign/core/Calendar';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { LayoutPanel } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Globe, Palette, Pencil, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useState, type MouseEvent } from 'react';
import { useCalendarSettings } from '../settings/account';
import type { CalendarRecord } from '../platform/calendar';
import { colourOf } from './colours';
import { isoDate } from './DateTimeField';
import type { Format } from './format';
import { ColourDot } from './parts';
import { useText } from './text';
import { sameZone } from './time';

export type CalendarAction = 'colour' | 'rename' | 'zone' | 'delete';

export interface SidePanelProps {
  calendars: CalendarRecord[];
  format: Format;
  cursor: CalendarDate;
  onSelectDay: (day: CalendarDate) => void;
  onNewEvent: () => void;
  onNewCalendar: () => void;
  onToggle: (calendar: CalendarRecord, visible: boolean) => void;
  onAction: (calendar: CalendarRecord, action: CalendarAction) => void;
  onChangeZone: () => void;
  onManageAccounts: () => void;
}

/** The panel beside Week, Day and Month: a way to add an event, the mini calendar, "My calendars" and the time zone. */
export function SidePanel({ calendars, format, cursor, onSelectDay, onNewEvent, onNewCalendar, onToggle, onAction, onChangeZone, onManageAccounts }: SidePanelProps) {
  const t = useText();
  return (
    <LayoutPanel hasDivider padding={4} width="calc(var(--spacing-12) * 6)" role="complementary" label={t('nav.calendar')}>
      <VStack gap={6}>
        <Button label={t('cal.newEvent')} tooltip={t('cal.newEvent.tip')} variant="primary" icon={<Icon icon={Plus} />} width="100%" onClick={onNewEvent} />
        <MiniMonth cursor={cursor} onSelect={onSelectDay} />
        <CalendarList calendars={calendars} format={format} onNew={onNewCalendar} onToggle={onToggle} onAction={onAction} />
        <VStack gap={1}>
          <Text type="supporting" color="secondary">{t('cal.timeZone')}</Text>
          <HStack gap={2} vAlign="center">
            <StackItem size="fill">
              <Text type="label" data-testid="zone-value">{format.zoneLabel(format.timeZone)}</Text>
            </StackItem>
            <StackItem size="static">
              <Button label={t('cal.change')} variant="secondary" size="sm" onClick={onChangeZone} />
            </StackItem>
          </HStack>
        </VStack>
        <HStack>
          <Button label={t('cal.manageAccounts')} variant="ghost" size="sm" icon={<Icon icon={SlidersHorizontal} />} onClick={onManageAccounts} />
        </HStack>
      </VStack>
    </LayoutPanel>
  );
}

/** Browsing months here does not move the main view; picking a day does, outside days of the shown month included. */
function MiniMonth({ cursor, onSelect }: { cursor: CalendarDate; onSelect: (day: CalendarDate) => void }) {
  const t = useText();
  const { firstDay } = useCalendarSettings();
  const [focus, setFocus] = useState<ISODateString>(isoDate(cursor));
  useEffect(() => { setFocus(isoDate(cursor)); }, [cursor]);
  // Astryx marks the days of the neighbouring months as unavailable (aria-disabled, not native), and the board lets you
  // pick them: the click still reaches this wrapper, which takes it from there.
  const pickOutside = (event: MouseEvent<HTMLElement>) => {
    const day = (event.target as Element).closest<HTMLElement>('button[data-date][aria-disabled="true"]');
    if (day?.dataset.date) onSelect(parseDate(day.dataset.date));
  };
  return (
    <VStack onClick={pickOutside}>
      <MiniCalendar
        aria-label={t('cal.mini.label')}
        value={isoDate(cursor)}
        onChange={(iso) => onSelect(parseDate(iso))}
        focusDate={focus}
        onFocusDateChange={setFocus}
        weekStartsOn={firstDay}
      />
    </VStack>
  );
}

function CalendarList({ calendars, format, onNew, onToggle, onAction }: {
  calendars: CalendarRecord[];
  format: Format;
  onNew: () => void;
  onToggle: SidePanelProps['onToggle'];
  onAction: SidePanelProps['onAction'];
}) {
  const t = useText();
  return (
    <VStack gap={1} role="group" aria-labelledby="cal-my-calendars">
      <HStack gap={2} vAlign="center">
        <StackItem size="fill">
          <Text as="h2" type="label" weight="semibold" id="cal-my-calendars">{t('cal.myCalendars')}</Text>
        </StackItem>
        <IconButton label={t('cal.newCalendar')} variant="ghost" size="sm" icon={<Icon icon={Plus} />} onClick={onNew} />
      </HStack>
      {calendars.map((calendar) => (
        <CalendarRow key={calendar.id} calendar={calendar} format={format} onToggle={onToggle} onAction={onAction} />
      ))}
    </VStack>
  );
}

function CalendarRow({ calendar, format, onToggle, onAction }: {
  calendar: CalendarRecord;
  format: Format;
  onToggle: SidePanelProps['onToggle'];
  onAction: SidePanelProps['onAction'];
}) {
  const t = useText();
  const offset = format.zoneOffset(format.timeZone);
  const inZone = sameZone(calendar.timezone, format.timeZone);
  const trailing = calendar.is_primary ? t('cal.primary') : !calendar.is_visible ? t('cal.hidden') : undefined;
  const items: DropdownMenuOption[] = [
    { label: t('cal.menu.colour'), icon: <Icon icon={Palette} size="sm" />, onClick: () => onAction(calendar, 'colour') },
    { label: t('cal.menu.rename'), icon: <Icon icon={Pencil} size="sm" />, onClick: () => onAction(calendar, 'rename') },
    {
      label: t('cal.menu.zone', { offset }),
      icon: <Icon icon={Globe} size="sm" />,
      description: inZone ? t('cal.menu.zoneSet') : undefined,
      isDisabled: inZone,
      onClick: () => onAction(calendar, 'zone'),
    },
    { type: 'divider' },
    { label: t('cal.menu.delete'), icon: <Icon icon={Trash2} size="sm" />, variant: 'destructive', onClick: () => onAction(calendar, 'delete') },
  ];
  return (
    <HStack gap={1} vAlign="center">
      <StackItem size="fill">
        <CheckboxInput
          size="sm"
          label={calendar.name}
          labelIcon={<ColourDot colour={colourOf(calendar.color)} />}
          value={calendar.is_visible}
          onChange={(visible) => onToggle(calendar, visible)}
        />
      </StackItem>
      {trailing && <Text type="supporting" color="secondary">{trailing}</Text>}
      <MoreMenu label={t('cal.calendarActions', { name: calendar.name })} size="sm" placement="end" items={items} />
    </HStack>
  );
}
