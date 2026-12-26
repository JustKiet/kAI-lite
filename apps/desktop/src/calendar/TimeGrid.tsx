import type { CalendarDate } from '@internationalized/date';
import { Button } from '@astryxdesign/core/Button';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid, GridSpan } from '@astryxdesign/core/Grid';
import { LayoutContent } from '@astryxdesign/core/Layout';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useLayoutEffect, useMemo, useRef, type CSSProperties, type MouseEvent } from 'react';
import type { EventOccurrence } from '../platform/calendar';
import type { CalendarLookup } from './data';
import { useEventText } from './eventText';
import type { Format } from './format';
import { hueOf } from './colours';
import { ColourDot } from './parts';
import { useText } from './text';
import {
  DAY_MINUTES, allDayBars, atTime, daySegments, instantOfIso, layoutLanes, occurrenceKey, wallMinutes, type Segment,
} from './time';

/*
 * Astryx has no scheduler, so the week grid is composed from Stack, Grid, Divider and ClickableCard. Sizes come from spacing
 * tokens; only what depends on the data (where an event sits in the day, which columns an all-day bar spans) and the three
 * things no component prop expresses (a sticky header, the positioning context of a day column, the current-time line) are
 * inline styles. Each one is listed in .idea/progress/astryx-calendar.md.
 */

/** One hour of the grid: 3.5rem, built from spacing tokens (56 px at the default root size, as the board draws it). */
const HOUR = 'calc(var(--spacing-12) + var(--spacing-2))';
const DAY = `calc(${HOUR} * 24)`;
/** The column of hour labels. */
const GUTTER = 'var(--spacing-12)';
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** Open on the working day: this hour sits at the top of the grid. */
const OPEN_AT_HOUR = 8;
/** With today in view the now line opens this far (a fraction) down the visible grid. */
const NOW_AT = 0.2;
/** The opening hour starts this far below the sticky header, so its label and the events that start then stay readable. */
const LEAD_MINUTES = 15;
/** A block this long (in minutes) or longer has room for a second line. */
const META_MIN_MINUTES = 40;
const MIN_BLOCK = `calc(${HOUR} * 0.4)`;

/** Kept at the top while the hours scroll under it. */
const STICKY: CSSProperties = { position: 'sticky', insetBlockStart: 0, zIndex: 2, backgroundColor: 'var(--color-background-surface)' };
/** The positioning context of a day column: events and the now line are placed inside it. */
const POSITIONED: CSSProperties = { position: 'relative' };
const TODAY_COLUMN: CSSProperties = { position: 'relative', backgroundColor: 'var(--color-accent-muted)' };

export interface TimeGridProps {
  days: CalendarDate[];
  events: EventOccurrence[];
  lookup: CalendarLookup;
  format: Format;
  today: CalendarDate;
  cursor: CalendarDate;
  now: number;
  label: string;
  onCreate: (start: number, allDay?: boolean) => void;
  onOpen: (event: EventOccurrence) => void;
  onOpenDay?: (day: CalendarDate) => void;
}

/** The Week and Day views: one grid, seven columns or one. */
export function TimeGrid({ days, events, lookup, format, today, cursor, now, label, onCreate, onOpen, onOpenDay }: TimeGridProps) {
  const t = useText();
  const text = useEventText(format);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const { bars } = useMemo(() => allDayBars(events, days, format.timeZone), [events, days, format.timeZone]);
  const columns = days.length;
  const todayIndex = days.findIndex((day) => day.compare(today) === 0);

  // Open on the working day, or with the now line a fifth of the way down when today is in view.
  useLayoutEffect(() => {
    const area = scroller.current;
    const body = grid.current;
    if (!area || !body) return;
    // Where the 00:00 line sits in the scrolled content; the sticky header ends there.
    const top = body.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop;
    const perMinute = body.getBoundingClientRect().height / DAY_MINUTES;
    // The scroll position is the point of the day at the first row under the sticky header.
    const wanted = todayIndex >= 0
      ? wallMinutes(Date.now(), format.timeZone) * perMinute - (area.clientHeight - top) * NOW_AT
      : OPEN_AT_HOUR * 60 * perMinute;
    // Snapped so the top edge sits a quarter hour above a whole hour: that hour's label is not cut by the header.
    const hour = perMinute * 60;
    const lead = perMinute * LEAD_MINUTES;
    area.scrollTop = Math.max(Math.round((wanted + lead) / hour) * hour - lead, 0);
    // Only when the grid first mounts: later range changes keep the scroll position.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pointerCreate = (day: CalendarDate) => (event: MouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest('[data-event], button, a')) return;
    const rect = event.currentTarget.getBoundingClientRect();
    // Half-hour slots, the last one starting at 23:30.
    const slot = Math.min(Math.floor(((event.clientY - rect.top) / rect.height) * 48), 47);
    onCreate(atTime(day, Math.floor(slot / 2), (slot % 2) * 30, format.timeZone));
  };

  return (
    <LayoutContent ref={scroller} padding={0} role="region" label={label} tabIndex={0} data-testid="time-grid" data-calendar-view="">
      <VStack style={STICKY}>
        <HStack>
          <VStack width={GUTTER} />
          <StackItem size="fill">
            <Grid columns={columns}>
              {days.map((day) => {
                const isToday = day.compare(today) === 0;
                const isCursor = columns > 1 && day.compare(cursor) === 0;
                const date = format.dayLong(day);
                return (
                  <VStack key={day.toString()} align="center" gap={1} paddingBlock={2}>
                    <Text type="supporting" weight={isToday ? 'semibold' : undefined}>{format.weekdayShort(day)}</Text>
                    {onOpenDay && columns > 1 ? (
                      <Button
                        label={t('cal.openDay', { date })}
                        variant={isToday ? 'primary' : isCursor ? 'secondary' : 'ghost'}
                        size="sm"
                        aria-current={isToday ? 'date' : undefined}
                        onClick={() => onOpenDay(day)}
                      >
                        {day.day}
                      </Button>
                    ) : (
                      <Text type="large" weight="semibold" color={isToday ? 'accent' : undefined}>{day.day}</Text>
                    )}
                  </VStack>
                );
              })}
            </Grid>
          </StackItem>
        </HStack>
        <HStack>
          <VStack width={GUTTER} vAlign="start" paddingBlock={2} paddingInlineEnd={2}>
            <Text type="supporting" size="xsm" justify="end">{t('cal.allDay')}</Text>
          </VStack>
          <StackItem size="fill">
            <VStack
              paddingBlock={1}
              minHeight="var(--spacing-8)"
              onClick={(event) => {
                if ((event.target as Element).closest('[data-event], button')) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const column = Math.floor(((event.clientX - rect.left) / rect.width) * columns);
                if (column >= 0 && column < columns) onCreate(atTime(days[column], 0, 0, format.timeZone), true);
              }}
            >
              <Grid columns={columns} rowGap={1}>
                {bars.map(({ event, from, to, row }) => (
                  <GridSpan key={occurrenceKey(event)} style={{ gridColumn: `${from + 1} / ${to + 2}`, gridRow: row + 1 }}>
                    <ClickableCard
                      data-event=""
                      label={text.name(event)}
                      variant={hueOf(lookup.colour(event))}
                      padding={1}
                      onClick={() => onOpen(event)}
                    >
                      <HStack gap={1} vAlign="center">
                        <ColourDot colour={lookup.colour(event)} />
                        <Text type="supporting" color="inherit" maxLines={1}>{text.title(event)}</Text>
                      </HStack>
                    </ClickableCard>
                  </GridSpan>
                ))}
              </Grid>
            </VStack>
          </StackItem>
        </HStack>
        <Divider />
      </VStack>

      <HStack ref={grid}>
        <VStack width={GUTTER} aria-hidden="true">
          {HOURS.map((hour) => (
            <VStack key={hour} height={HOUR} paddingInlineEnd={2} vAlign="start">
              {hour > 0 && <Text type="supporting" size="xsm" justify="end">{format.hour(hour)}</Text>}
            </VStack>
          ))}
        </VStack>
        <StackItem size="fill">
          <Grid columns={columns} height={DAY}>
            {days.map((day, column) => {
              const isToday = column === todayIndex;
              // One column needs no mark of its own.
              const tint = isToday && columns > 1;
              const laid = layoutLanes(daySegments(events, day, format.timeZone));
              return (
                <HStack key={day.toString()} gap={0}>
                  <Divider orientation="vertical" />
                  <StackItem size="fill">
                    <VStack
                      role="group"
                      aria-label={format.dayLong(day)}
                      height={DAY}
                      style={tint ? TODAY_COLUMN : POSITIONED}
                      data-today={isToday || undefined}
                      onClick={pointerCreate(day)}
                    >
                      {HOURS.map((hour) => (
                        <VStack key={hour} height={HOUR}>
                          <Divider />
                        </VStack>
                      ))}
                      {laid.map(({ item, lane, lanes }) => (
                        <Block
                          key={`${occurrenceKey(item.event)}#${day.toString()}`}
                          segment={item}
                          lane={lane}
                          lanes={lanes}
                          lookup={lookup}
                          format={format}
                          text={text}
                          onOpen={onOpen}
                        />
                      ))}
                      {isToday && <NowLine now={now} timeZone={format.timeZone} />}
                    </VStack>
                  </StackItem>
                </HStack>
              );
            })}
          </Grid>
        </StackItem>
      </HStack>
    </LayoutContent>
  );
}

/** The current time: an accent line across today's column with a dot at its start. */
function NowLine({ now, timeZone }: { now: number; timeZone: string }) {
  const top = `${(wallMinutes(now, timeZone) / DAY_MINUTES) * 100}%`;
  return (
    <HStack
      aria-hidden="true"
      data-testid="now-line"
      vAlign="center"
      style={{ position: 'absolute', insetInline: 0, top, transform: 'translateY(-50%)', pointerEvents: 'none', zIndex: 1 }}
    >
      <StatusDot variant="accent" label="" />
      <StackItem size="fill" style={{ borderBlockStart: 'calc(var(--border-width) * 2) solid var(--color-accent)' }} />
    </HStack>
  );
}

function Block({ segment, lane, lanes, lookup, format, text, onOpen }: {
  segment: Segment;
  lane: number;
  lanes: number;
  lookup: CalendarLookup;
  format: Format;
  text: ReturnType<typeof useEventText>;
  onOpen: (event: EventOccurrence) => void;
}) {
  const { event, startMin, endMin } = segment;
  const place = text.place(event);
  const meta = lanes > 1 ? format.time(instantOfIso(event.start_time)) : [text.when(event), place].filter(Boolean).join(' · ');
  const style: CSSProperties = {
    position: 'absolute',
    top: `${(startMin / DAY_MINUTES) * 100}%`,
    height: `${((endMin - startMin) / DAY_MINUTES) * 100}%`,
    minHeight: MIN_BLOCK,
    insetInlineStart: `calc(${(lane / lanes) * 100}% + var(--spacing-1))`,
    width: `calc(${100 / lanes}% - var(--spacing-1))`,
  };
  return (
    <ClickableCard
      data-event=""
      label={text.name(event)}
      variant={hueOf(lookup.colour(event))}
      padding={1}
      style={style}
      onClick={() => onOpen(event)}
    >
      <VStack gap={0}>
        <Text type="label" maxLines={1}>{text.title(event)}</Text>
        {endMin - startMin >= META_MIN_MINUTES && <Text type="supporting" maxLines={1}>{meta}</Text>}
      </VStack>
    </ClickableCard>
  );
}
