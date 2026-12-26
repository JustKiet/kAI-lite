import type { CalendarDate } from '@internationalized/date';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate, useParams } from 'react-router';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useCalendarSettings } from '../settings/account';
import { dayOf, deviceZone, isViewKind, parseDay, stepCursor, validZone, viewRange, type ViewKind } from './time';

/** What the calendar remembers between visits: the last view and a display time zone. */
interface CalendarPrefs {
  view: ViewKind;
  /** A display zone chosen in this app. `null` follows the device. Calendars keep their own zones on the server. */
  timeZone: string | null;
  setView: (view: ViewKind) => void;
  setTimeZone: (timeZone: string | null) => void;
}

export const useCalendarPrefs = create<CalendarPrefs>()(persist((set) => ({
  view: 'week',
  timeZone: null,
  setView: (view) => set({ view }),
  setTimeZone: (timeZone) => set({ timeZone }),
}), { name: 'kai.calendar', version: 1 }));

/** The zone the grid is drawn in. */
export function useViewerZone() {
  const chosen = useCalendarPrefs((state) => state.timeZone);
  const device = useMemo(deviceZone, []);
  return validZone(chosen) ? chosen : device;
}

/** The current time, refreshed every `intervalMs`: the "now" line and what "today" means. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** The shell turns the sidebar into a drawer under 900 px; the calendar tightens its header at the same width. */
const NARROW = '(max-width: 899px)';
export function useNarrow() {
  return useSyncExternalStore(
    (notify) => {
      const media = window.matchMedia(NARROW);
      media.addEventListener('change', notify);
      return () => media.removeEventListener('change', notify);
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
}

export interface CalendarRoute {
  view: ViewKind;
  cursor: CalendarDate;
  today: CalendarDate;
  range: ReturnType<typeof viewRange>;
  /** −1 or 1 after the last range change, so the view can slide the way the user moved. */
  direction: 1 | -1;
  setView: (view: ViewKind) => void;
  goTo: (day: CalendarDate, view?: ViewKind) => void;
  step: (direction: 1 | -1) => void;
  /** Moves the date by whole days (the arrow keys). */
  move: (days: number) => void;
  goToday: () => void;
  /**
   * The view and date the address holds right now. React draws a navigation a moment after the address changes, so a
   * second key press that arrives in between must start from here and not from what is on screen.
   */
  latest: () => { view: ViewKind; cursor: CalendarDate };
}

/** The view and date a `/calendar/*` path names; whatever it leaves out falls back to the last used view and today. */
function resolveRoute(splat: string, remembered: ViewKind, today: CalendarDate) {
  const [viewSegment, daySegment] = splat.split('/');
  return { view: isViewKind(viewSegment) ? viewSegment : remembered, cursor: parseDay(daySegment) ?? today };
}

/**
 * The view and date live in the URL (`/calendar/week/2026-10-09`) so Back and
 * Forward walk through them. A bare `/calendar` opens the last used view today.
 */
export function useCalendarRoute(timeZone: string, now: number): CalendarRoute {
  const navigate = useNavigate();
  const splat = useParams()['*'] ?? '';
  const remembered = useCalendarPrefs((state) => state.view);
  const rememberView = useCalendarPrefs((state) => state.setView);
  const today = dayOf(now, timeZone);
  const { view, cursor } = resolveRoute(splat, remembered, today);
  const cursorKey = cursor.toString();
  const { firstDay } = useCalendarSettings();
  const range = useMemo(() => viewRange(view, cursor, firstDay), [view, cursorKey, firstDay]);

  // The direction of the last range change, read while rendering so the slide matches the very render it starts in.
  const lastStart = useRef(range.start);
  const lastDirection = useRef<1 | -1>(1);
  const order = range.start.compare(lastStart.current);
  if (order !== 0) {
    lastDirection.current = order > 0 ? 1 : -1;
    lastStart.current = range.start;
  }
  const direction = lastDirection.current;

  const to = useCallback((next: ViewKind, day: CalendarDate) => navigate(`/calendar/${next}/${day.toString()}`), [navigate]);

  return useMemo(() => {
    const latest = () => {
      // The router is a HashRouter: `#/calendar/week/2026-10-09`. Anything else means the calendar is being left.
      const path = /^#?\/calendar(?:\/([^?#]*))?/.exec(window.location.hash);
      return path ? resolveRoute(path[1] ?? '', useCalendarPrefs.getState().view, today) : { view, cursor };
    };
    return {
      view, cursor, today, range, direction, latest,
      setView: (next) => { rememberView(next); to(next, latest().cursor); },
      goTo: (day, next) => {
        const at = latest();
        if (next && next !== at.view) rememberView(next);
        to(next ?? at.view, day);
      },
      step: (by) => { const at = latest(); to(at.view, stepCursor(at.view, at.cursor, by)); },
      move: (days) => { const at = latest(); to(at.view, at.cursor.add({ days })); },
      goToday: () => to(latest().view, today),
    };
  }, [view, cursorKey, today.toString(), range, direction, to, rememberView]);
}
