import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import type { EventOccurrence } from '../platform/calendar';
import type { Format } from './format';
import { coveredDays, dayOf, instantOfIso } from './time';

/** Words for an occurrence: its title, when it happens, and the label a screen reader gets. */
export function useEventText(format: Format) {
  const intl = useIntl();
  return useMemo(() => {
    const title = (event: Pick<EventOccurrence, 'title'>) => event.title.trim() || intl.formatMessage({ id: 'cal.noTitle' });

    /** "09:00 – 09:15", "All day", or "Mon 22:00 → Tue 02:00" when it crosses midnight. */
    const when = (event: EventOccurrence) => {
      if (event.is_all_day) return intl.formatMessage({ id: 'cal.allDay' });
      const start = instantOfIso(event.start_time);
      const end = instantOfIso(event.end_time);
      const crosses = end > start && dayOf(end - 1, format.timeZone).compare(dayOf(start, format.timeZone)) > 0;
      return crosses
        ? intl.formatMessage({ id: 'cal.span' }, { start: format.weekdayTime(start), end: format.weekdayTime(end) })
        : format.timeRange(start, end);
    };

    const place = (event: EventOccurrence) => event.location?.trim() || '';

    /** The accessible name of an event button: "Standup, Fri 9 Oct 09:00 – 09:15, Room 2A". */
    const name = (event: EventOccurrence) => {
      const day = format.dayShort(coveredDays(event, format.timeZone)[0]);
      const text = `${day} ${when(event)}`;
      const where = place(event);
      return where
        ? intl.formatMessage({ id: 'cal.event.where' }, { title: title(event), when: text, place: where })
        : intl.formatMessage({ id: 'cal.event.at' }, { title: title(event), when: text });
    };

    return { title, when, place, name };
  }, [intl, format]);
}
