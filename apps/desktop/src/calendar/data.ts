import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { Client } from '../platform/client';
import type { CalendarRecord, EventOccurrence } from '../platform/calendar';
import { colourOf, type Colour } from './colours';
import { rangeInstants, type DayRange } from './time';

/** Every key sits under `['calendar']`, so one write can refresh whatever range is on screen. */
export const calendarKeys = {
  all: ['calendar'] as const,
  accounts: ['calendar', 'accounts'] as const,
  calendars: ['calendar', 'calendars'] as const,
  events: (start: string, end: string) => ['calendar', 'events', start, end] as const,
  event: (id: string) => ['calendar', 'event', id] as const,
};

export function useAccounts(client: Client) {
  return useQuery({ queryKey: calendarKeys.accounts, queryFn: () => client.calendarAccounts() });
}

export function useCalendars(client: Client) {
  return useQuery({ queryKey: calendarKeys.calendars, queryFn: () => client.calendarList() });
}

/** The occurrences overlapping a range, series expanded by the service. Keeps the previous range on screen while the next loads. */
export function useOccurrences(client: Client, range: DayRange, timeZone: string, enabled: boolean) {
  const { start, end } = useMemo(() => rangeInstants(range, timeZone), [range.start.toString(), range.end.toString(), timeZone]); // eslint-disable-line react-hooks/exhaustive-deps
  const startAfter = start.toISOString();
  const endBefore = end.toISOString();
  return useQuery({
    queryKey: calendarKeys.events(startAfter, endBefore),
    queryFn: ({ signal }) => client.calendarOccurrences(startAfter, endBefore, signal),
    placeholderData: keepPreviousData,
    enabled,
    // Agents can change events while this screen is open.
    refetchInterval: 60_000,
  });
}

export function useEventRecord(client: Client, id: string | undefined) {
  return useQuery({
    queryKey: calendarKeys.event(id ?? 'none'),
    queryFn: ({ signal }) => client.calendarEvent(id!, signal),
    enabled: Boolean(id),
    gcTime: 0,
  });
}

/** Writes refresh the lists, but not the open dialog's event record: it would 404 for what the write just deleted. */
export function useCalendarMutation<Variables, Result>(run: (variables: Variables) => Promise<Result>) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => queries.invalidateQueries({ queryKey: calendarKeys.all, predicate: (query) => query.queryKey[1] !== 'event' }),
  });
}

/** What the views need to paint an occurrence: its colour and its calendar's name. */
export function useCalendarLookup(calendars: CalendarRecord[] | undefined) {
  return useMemo(() => {
    const byId = new Map((calendars ?? []).map((calendar) => [calendar.id, calendar]));
    return {
      calendar: (id: string) => byId.get(id),
      colour: (event: Pick<EventOccurrence, 'calendar_id' | 'color'>): Colour =>
        colourOf(event.color || byId.get(event.calendar_id)?.color),
    };
  }, [calendars]);
}

export type CalendarLookup = ReturnType<typeof useCalendarLookup>;
