import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { ButtonGroup } from '@astryxdesign/core/ButtonGroup';
import { Center } from '@astryxdesign/core/Center';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { VStack } from '@astryxdesign/core/Stack';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CalendarRecord, EventOccurrence } from '../platform/calendar';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import { useEntrance } from '../shell/entrance';
import { PageHeader, Screen } from '../shell/Page';
import { useShell } from '../shell/store';
import { toast } from '../shell/toast';
import { AgendaView } from './AgendaView';
import { CalendarDialogs, type CalendarDialog } from './CalendarDialogs';
import { calendarKeys, useAccounts, useCalendarLookup, useCalendarMutation, useCalendars, useOccurrences } from './data';
import { EventEditor, type Editing } from './EventEditor';
import { useFormat } from './format';
import { MonthView } from './MonthView';
import { SidePanel, type CalendarAction } from './SidePanel';
import { useCalendarRoute, useNarrow, useNow, useViewerZone } from './state';
import { useText } from './text';
import { TimeGrid } from './TimeGrid';
import { VIEWS, newEventStart, rangeDays, type ViewKind } from './time';

/** The side panel needs room for the mini calendar and the week still needs seven readable columns. */
const SIDE_MIN_WIDTH = 860;

/** The width of an element, kept up to date while it resizes. `ref` is a callback ref: it follows the element if it changes. */
function useWidth<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    if (!element) return undefined;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width] as const;
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
/** Dialogs, menus, option lists and grids (the mini calendar's days) own their keys. */
const inWidget = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest('dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="grid"]'));

export function Calendar({ client }: { client: Client; identity: WorkspaceIdentity }) {
  const t = useText();
  const zone = useViewerZone();
  const now = useNow();
  const route = useCalendarRoute(zone, now);
  const entrance = useEntrance<HTMLDivElement>(`${route.view} ${route.range.start}`);
  const format = useFormat(zone);
  const narrow = useNarrow();
  const [rootRef, width] = useWidth<HTMLDivElement>();
  const showSide = width === undefined || width >= SIDE_MIN_WIDTH;
  const queries = useQueryClient();

  const calendars = useCalendars(client);
  const accounts = useAccounts(client);
  const hasCalendars = (calendars.data?.length ?? 0) > 0;
  const occurrences = useOccurrences(client, route.range, zone, hasCalendars);
  const lookup = useCalendarLookup(calendars.data);
  const days = useMemo(() => rangeDays(route.range), [route.range]);
  const events = occurrences.data ?? [];

  const [editing, setEditing] = useState<Editing>();
  const [dialog, setDialog] = useState<CalendarDialog>();

  const create = useCallback((start?: number, allDay?: boolean) => {
    if (!hasCalendars) return;
    setEditing({ mode: 'create', start: start ?? newEventStart(route.cursor, Date.now(), zone), allDay });
  }, [hasCalendars, route.cursor, zone]);

  // ⌘N creates an event on this screen.
  const setNewItem = useShell((state) => state.setNewItem);
  useEffect(() => {
    setNewItem(() => create());
    return () => setNewItem(undefined);
  }, [create, setNewItem]);

  const setup = useCalendarMutation(() => client.calendarSetup(zone));
  const visibility = useMutationVisibility(client);

  // Keyboard: C new event, T today, D/W/M/A views, arrows move the day, PageUp/PageDown the range.
  const keyState = useRef({ route, create, hasCalendars, editing, dialog });
  keyState.current = { route, create, hasCalendars, editing, dialog };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const { route: current, create: add, hasCalendars: ready, editing: open, dialog: modal } = keyState.current;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || !ready || open || modal) return;
      if (typing(event.target) || inWidget(event.target)) return;
      const key = event.key;
      const lower = key.toLowerCase();
      const onView = event.target === document.body || (event.target instanceof Element && Boolean(event.target.closest('[data-calendar-view]')));
      const view = { d: 'day', w: 'week', m: 'month', a: 'agenda' }[lower] as ViewKind | undefined;
      if (lower === 'c') add();
      else if (lower === 't') current.goToday();
      else if (view) current.setView(view);
      else if (key === 'PageUp') current.step(-1);
      else if (key === 'PageDown') current.step(1);
      else if (onView && (key === 'ArrowLeft' || key === 'ArrowRight')) current.move(key === 'ArrowLeft' ? -1 : 1);
      else if (onView && current.latest().view === 'month' && (key === 'ArrowUp' || key === 'ArrowDown')) current.move(key === 'ArrowUp' ? -7 : 7);
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const title = format.rangeTitle(route.view, route.range, route.cursor, narrow);
  const [previousLabel, nextLabel] = (['previous', 'next'] as const).map((side) => t(`cal.${side}.${route.view}`));
  const viewName = (view: ViewKind) => t(`cal.view.${view}`);
  const fetching = calendars.isFetching || occurrences.isFetching;
  const open = (occurrence: EventOccurrence) => setEditing({ mode: 'edit', occurrence });

  const onAction = (calendar: CalendarRecord, action: CalendarAction) => {
    if (action === 'zone') {
      void client.updateCalendar(calendar.id, { timezone: zone }).then(() => {
        void queries.invalidateQueries({ queryKey: calendarKeys.all });
        toast({ tone: 'success', title: t('cal.zoneSaved', { zone }) });
      }).catch(() => toast({ tone: 'danger', title: t('cal.saveFailed') }));
    } else setDialog({ kind: action, calendar });
  };

  const ready = !calendars.isPending && !calendars.isError && hasCalendars;

  // The three states before there is a calendar to show, each in the screen's frame.
  if (!ready) {
    let body;
    if (calendars.isPending) {
      body = <Center minHeight="100%"><Spinner size="md" label={t('cal.loading')} /></Center>;
    } else if (calendars.isError) {
      body = (
        <Banner
          status="error"
          title={t('cal.loadFailed')}
          description={t('cal.loadFailedHint')}
          collapsible={false}
          endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={() => void calendars.refetch()} />}
        />
      );
    } else {
      body = (
        <Center minHeight="100%">
          <VStack gap={4} align="center">
            <EmptyState
              headingLevel={2}
              icon={<Icon icon={CalendarDays} size="lg" />}
              title={t('cal.setup.title')}
              description={t('cal.setup.body')}
              actions={(
                <Button
                  label={t('cal.setup.action')}
                  variant="primary"
                  icon={<Icon icon={Plus} />}
                  isLoading={setup.isPending}
                  onClick={() => setup.mutate(undefined, { onSuccess: () => toast({ tone: 'success', title: t('cal.setup.done') }) })}
                />
              )}
            />
            {setup.isError && <Banner status="error" title={t('cal.setup.failed')} collapsible={false} role="alert" />}
          </VStack>
        </Center>
      );
    }
    // A fragment, like the calendar below: the page stays when the calendars arrive, so it enters only once.
    return <><Screen ref={rootRef} header={<PageHeader title={t('nav.calendar')} />} content={<LayoutContent>{body}</LayoutContent>} /></>;
  }

  const viewItems: DropdownMenuOption[] = VIEWS.map((view) => ({
    label: viewName(view),
    icon: view === route.view ? <Icon icon={Check} size="sm" /> : undefined,
    endContent: <Kbd keys={view[0]} />,
    onClick: () => route.setView(view),
  }));

  const header = (
    <PageHeader title={title} extra={fetching ? <Spinner size="sm" aria-label={t('cal.updating')} /> : undefined}>
      <ButtonGroup label={t('cal.navigate')}>
        {!(narrow && route.view === 'agenda') && (
          <IconButton label={previousLabel} variant="secondary" icon={<Icon icon={ChevronLeft} />} onClick={() => route.step(-1)} />
        )}
        <Button label={t('cal.today')} variant="secondary" onClick={route.goToday} />
        {!(narrow && route.view === 'agenda') && (
          <IconButton label={nextLabel} variant="secondary" icon={<Icon icon={ChevronRight} />} onClick={() => route.step(1)} />
        )}
      </ButtonGroup>
      {narrow ? (
        <>
          <DropdownMenu
            button={{ label: t('cal.view.current', { view: viewName(route.view) }), variant: 'secondary', children: viewName(route.view) }}
            placement="below"
            alignment="end"
            items={viewItems}
          />
          <IconButton label={t('cal.newEvent')} variant="primary" icon={<Icon icon={Plus} />} onClick={() => create()} />
        </>
      ) : (
        <SegmentedControl label={t('cal.view')} value={route.view} onChange={(view) => route.setView(view as ViewKind)}>
          {VIEWS.map((view) => <SegmentedControlItem key={view} value={view} label={viewName(view)} />)}
        </SegmentedControl>
      )}
    </PageHeader>
  );

  const view = route.view === 'month' ? (
    <MonthView
      days={days} cursor={route.cursor} today={route.today} events={events} lookup={lookup} format={format}
      label={t('cal.month.label', { date: title })}
      onCreate={create} onOpen={open}
      onSelectDay={(day) => route.goTo(day)} onOpenDay={(day) => route.goTo(day, 'day')}
    />
  ) : route.view === 'agenda' ? (
    <AgendaView
      range={route.range} today={route.today} events={events} lookup={lookup} format={format}
      loading={occurrences.isPending}
      label={t('cal.agenda.label', { range: title })}
      onNewEvent={() => create()} onOpen={open}
    />
  ) : (
    <TimeGrid
      days={days} cursor={route.cursor} today={route.today} now={now} events={events} lookup={lookup} format={format}
      label={t(route.view === 'day' ? 'cal.day.label' : 'cal.week.label', { date: title })}
      onCreate={create} onOpen={open}
      onOpenDay={(day) => route.goTo(day, 'day')}
    />
  );

  return (
    <>
      <Screen
        ref={rootRef}
        start={showSide ? (
          <SidePanel
            calendars={calendars.data!}
            format={format}
            cursor={route.cursor}
            onSelectDay={(day) => route.goTo(day)}
            onNewEvent={() => create()}
            onNewCalendar={() => setDialog({ kind: 'new' })}
            onToggle={(calendar, visible) => visibility.mutate({ id: calendar.id, visible })}
            onAction={onAction}
            onChangeZone={() => setDialog({ kind: 'zone' })}
            onManageAccounts={() => setDialog({ kind: 'accounts' })}
          />
        ) : undefined}
        header={header}
        content={(
          <Layout
            ref={entrance}
            height="fill"
            header={occurrences.isError ? (
              <LayoutHeader padding={3}>
                <Banner
                  status="error"
                  title={t('cal.eventsFailed')}
                  collapsible={false}
                  endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={() => void occurrences.refetch()} />}
                />
              </LayoutHeader>
            ) : undefined}
            content={view}
          />
        )}
      />
      <EventEditor
        client={client} editing={editing} calendars={calendars.data!} format={format} zone={zone}
        onClose={() => setEditing(undefined)}
      />
      <CalendarDialogs client={client} dialog={dialog} calendars={calendars.data!} accounts={accounts.data ?? []} format={format} onClose={() => setDialog(undefined)} />
    </>
  );
}

/** Showing or hiding a calendar updates the list at once, and rolls back if the service refuses. */
function useMutationVisibility(client: Client) {
  const queries = useQueryClient();
  const t = useText();
  return useCalendarMutation(async ({ id, visible }: { id: string; visible: boolean }) => {
    queries.setQueryData<CalendarRecord[]>(calendarKeys.calendars, (list) => list?.map((item) => (item.id === id ? { ...item, is_visible: visible } : item)));
    try {
      return await client.updateCalendar(id, { is_visible: visible });
    } catch (error) {
      await queries.invalidateQueries({ queryKey: calendarKeys.calendars });
      toast({ tone: 'danger', title: t('cal.saveFailed') });
      throw error;
    }
  });
}
