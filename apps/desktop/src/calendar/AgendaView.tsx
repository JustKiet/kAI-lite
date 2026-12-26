import type { CalendarDate } from '@internationalized/date';
import { Button } from '@astryxdesign/core/Button';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { LayoutContent } from '@astryxdesign/core/Layout';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { CalendarDays, Plus } from 'lucide-react';
import { useMemo } from 'react';
import type { EventOccurrence } from '../platform/calendar';
import type { CalendarLookup } from './data';
import { useEventText } from './eventText';
import type { Format } from './format';
import { ColourDot } from './parts';
import { useText } from './text';
import { agendaGroups, occurrenceKey, type DayRange } from './time';

/** The list stays this wide (45rem) however wide the window is. */
const LIST_WIDTH = 'calc(var(--spacing-12) * 15)';
/** The column of times (9rem) holds "Mon 22:00 → Tue 02:00" on two lines. */
const WHEN_WIDTH = 'calc(var(--spacing-12) * 3)';

export interface AgendaViewProps {
  range: DayRange;
  today: CalendarDate;
  events: EventOccurrence[];
  lookup: CalendarLookup;
  format: Format;
  loading: boolean;
  label: string;
  onNewEvent: () => void;
  onOpen: (event: EventOccurrence) => void;
}

/** The Agenda view: the next 30 days that have events, grouped by day. */
export function AgendaView({ range, today, events, lookup, format, loading, label, onNewEvent, onOpen }: AgendaViewProps) {
  const t = useText();
  const text = useEventText(format);
  const groups = useMemo(() => agendaGroups(events, range, format.timeZone), [events, range, format.timeZone]);

  const heading = (first: CalendarDate, last: CalendarDate) => {
    if (first.compare(last) === 0) {
      if (first.compare(today) === 0) return t('cal.agenda.today', { date: format.dayShort(first) });
      if (first.compare(today.add({ days: 1 })) === 0) return t('cal.agenda.tomorrow', { date: format.dayShort(first) });
    }
    return format.agendaDays(first, last);
  };

  return (
    <LayoutContent padding={6} role="region" label={label} tabIndex={0} data-testid="agenda" data-calendar-view="">
      <HStack hAlign="center">
        <VStack width="100%" maxWidth={LIST_WIDTH} gap={6}>
          {loading ? (
            <VStack gap={2} role="status" aria-busy="true" aria-label={t('cal.loading')}>
              {[0, 1, 2, 3, 4, 5].map((index) => <Skeleton key={index} index={index} height={48} />)}
            </VStack>
          ) : groups.length === 0 ? (
            <EmptyState
              headingLevel={2}
              icon={<Icon icon={CalendarDays} size="lg" />}
              title={t('cal.agenda.emptyTitle')}
              description={t('cal.agenda.emptyBody')}
              actions={<Button label={t('cal.newEvent')} variant="primary" icon={<Icon icon={Plus} />} onClick={onNewEvent} />}
            />
          ) : groups.map((group) => {
            const id = `agenda-${group.first.toString()}`;
            const isToday = group.first.compare(today) === 0;
            return (
              <VStack key={group.first.toString()} as="section" aria-labelledby={id} gap={1}>
                <Text as="h2" id={id} type="label" weight="semibold" color={isToday ? 'accent' : undefined}>
                  {heading(group.first, group.last)}
                </Text>
                {group.items.map((event) => {
                  const place = text.place(event);
                  return (
                    <ClickableCard key={occurrenceKey(event)} variant="transparent" padding={2} label={text.name(event)} onClick={() => onOpen(event)}>
                      <HStack gap={3} vAlign="center">
                        <VStack width={WHEN_WIDTH}>
                          <Text type="supporting" hasTabularNumbers>{text.when(event)}</Text>
                        </VStack>
                        <ColourDot colour={lookup.colour(event)} size="sm" />
                        <StackItem size="fill">
                          <VStack gap={0}>
                            <Text type="label" maxLines={1}>{text.title(event)}</Text>
                            {place && <Text type="supporting" maxLines={1}>{place}</Text>}
                          </VStack>
                        </StackItem>
                      </HStack>
                    </ClickableCard>
                  );
                })}
              </VStack>
            );
          })}
        </VStack>
      </HStack>
    </LayoutContent>
  );
}
