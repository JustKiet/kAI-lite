import type { CalendarDate } from '@internationalized/date';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Grid } from '@astryxdesign/core/Grid';
import { LayoutContent } from '@astryxdesign/core/Layout';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useMemo, type CSSProperties, type MouseEvent } from 'react';
import type { EventOccurrence } from '../platform/calendar';
import { hueOf } from './colours';
import type { CalendarLookup } from './data';
import { useEventText } from './eventText';
import type { Format } from './format';
import { useText } from './text';
import { atTime, coveredDays, dayItems, instantOfIso, occurrenceKey } from './time';

/** A cell lists this many events, then "+N more". */
const MAX_PER_DAY = 3;

/** The weekday names stay in view while a short window scrolls the weeks. */
const STICKY: CSSProperties = { position: 'sticky', insetBlockStart: 0, zIndex: 1, backgroundColor: 'var(--color-background-surface)' };
/** The day under the arrow keys has an emphasised border on top of the card's own. */
const SELECTED: CSSProperties = { outline: 'var(--border-width) solid var(--color-border-emphasized)', outlineOffset: 'calc(var(--border-width) * -1)' };

export interface MonthViewProps {
  days: CalendarDate[];
  cursor: CalendarDate;
  today: CalendarDate;
  events: EventOccurrence[];
  lookup: CalendarLookup;
  format: Format;
  label: string;
  onCreate: (start: number, allDay?: boolean) => void;
  onOpen: (event: EventOccurrence) => void;
  onSelectDay: (day: CalendarDate) => void;
  onOpenDay: (day: CalendarDate) => void;
}

/** The Month view: the weekday names over a grid of day cards that fills the page, five or six weeks tall. */
export function MonthView({ days, cursor, today, events, lookup, format, label, onCreate, onOpen, onSelectDay, onOpenDay }: MonthViewProps) {
  const weeks = days.length / 7;
  return (
    <LayoutContent padding={2} role="region" label={label} tabIndex={0} data-testid="month-grid" data-calendar-view="">
      {/* The number of weeks (five or six) is data: the rows share the height, and none is shorter than its content. */}
      <Grid columns={7} gap={1} minHeight="100%" style={{ gridTemplateRows: `auto repeat(${weeks}, minmax(min-content, 1fr))` }}>
        {days.slice(0, 7).map((day) => (
          <HStack key={day.toString()} hAlign="center" paddingBlock={1} aria-hidden="true" style={STICKY}>
            <Text type="supporting" color="secondary">{format.weekdayShort(day)}</Text>
          </HStack>
        ))}
        {days.map((day) => (
          <MonthCell
            key={day.toString()}
            day={day}
            inMonth={day.month === cursor.month && day.year === cursor.year}
            isToday={day.compare(today) === 0}
            selected={day.compare(cursor) === 0}
            events={events}
            lookup={lookup}
            format={format}
            onCreate={onCreate}
            onOpen={onOpen}
            onSelectDay={onSelectDay}
            onOpenDay={onOpenDay}
          />
        ))}
      </Grid>
    </LayoutContent>
  );
}

function MonthCell({ day, inMonth, isToday, selected, events, lookup, format, onCreate, onOpen, onSelectDay, onOpenDay }: {
  day: CalendarDate;
  inMonth: boolean;
  isToday: boolean;
  selected: boolean;
  events: EventOccurrence[];
  lookup: CalendarLookup;
  format: Format;
  onCreate: MonthViewProps['onCreate'];
  onOpen: MonthViewProps['onOpen'];
  onSelectDay: MonthViewProps['onSelectDay'];
  onOpenDay: MonthViewProps['onOpenDay'];
}) {
  const t = useText();
  const text = useEventText(format);
  const items = useMemo(() => dayItems(events, day, format.timeZone), [events, day, format.timeZone]);
  const long = format.dayLong(day);
  const extra = items.length - MAX_PER_DAY;
  const onButton = (event: MouseEvent<HTMLElement>) => Boolean((event.target as Element).closest('button, [data-event]'));
  return (
    <Card
      variant={inMonth ? 'default' : 'transparent'}
      padding={1}
      role="group"
      aria-label={long}
      data-today={isToday || undefined}
      data-selected={selected || undefined}
      data-day={day.toString()}
      style={selected ? SELECTED : undefined}
      onClick={(event: MouseEvent<HTMLElement>) => { if (!onButton(event)) onSelectDay(day); }}
      onDoubleClick={(event: MouseEvent<HTMLElement>) => { if (!onButton(event)) onCreate(atTime(day, 9, 0, format.timeZone)); }}
    >
      <VStack gap={1}>
        <HStack>
          <Button
            label={t('cal.openDay', { date: long })}
            variant={isToday ? 'primary' : 'ghost'}
            size="sm"
            aria-current={isToday ? 'date' : undefined}
            onClick={() => onOpenDay(day)}
          >
            <Text type="label" color={isToday ? 'inherit' : inMonth ? 'primary' : 'secondary'}>{day.day}</Text>
          </Button>
        </HStack>
        {items.slice(0, MAX_PER_DAY).map((event) => {
          const [first, last] = coveredDays(event, format.timeZone);
          // All-day and multi-day events are bars; a timed event shows its start.
          const timed = !event.is_all_day && first.compare(last) === 0;
          return (
            <ClickableCard
              key={occurrenceKey(event)}
              data-event=""
              label={text.name(event)}
              variant={hueOf(lookup.colour(event))}
              padding={1}
              onClick={() => onOpen(event)}
            >
              <HStack gap={1} vAlign="center">
                {timed && <Text type="supporting" color="inherit" hasTabularNumbers>{format.time(instantOfIso(event.start_time))}</Text>}
                <Text type="supporting" color="inherit" weight="medium" maxLines={1}>{text.title(event)}</Text>
              </HStack>
            </ClickableCard>
          );
        })}
        {extra > 0 && (
          <HStack>
            <Button
              label={t('cal.moreLabel', { count: extra, date: long })}
              variant="ghost"
              size="sm"
              onClick={() => onOpenDay(day)}
            >
              {t('cal.more', { count: extra })}
            </Button>
          </HStack>
        )}
      </VStack>
    </Card>
  );
}
