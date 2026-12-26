/**
 * svc-calendar REST (`/calendar/*`). The shapes mirror the Go structs in
 * services/svc-calendar/internal/calendar. Timestamps are ISO 8601 with the
 * event's own UTC offset (`2026-10-09T09:00:00+07:00`).
 */

export interface CalendarAccount {
  id: string;
  user_id: string;
  provider: string;
  provider_account_id: string;
  account_email: string;
  token_expires_at: string | null;
  scopes: string[] | null;
  is_active: boolean;
  last_error: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface CalendarAccountInput {
  provider: string;
  provider_account_id: string;
  account_email: string;
  access_token: string;
  refresh_token?: string;
  scopes?: string[];
}

export interface CalendarRecord {
  id: string;
  account_id: string;
  name: string;
  description: string | null;
  color: string | null;
  timezone: string;
  access_role: string;
  is_primary: boolean;
  is_visible: boolean;
  sync_status: string;
  last_synced_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface CalendarInput {
  account_id: string;
  name: string;
  description?: string;
  color?: string;
  timezone?: string;
  is_primary?: boolean;
}

export type CalendarPatch = Partial<Pick<CalendarRecord, 'name' | 'description' | 'color' | 'timezone' | 'is_visible'>>;

export interface EventConference {
  provider: string | null;
  join_url: string | null;
  conference_id: string | null;
  passcode: string | null;
}

export interface EventAttendee {
  id: string;
  event_id: string;
  email: string;
  display_name: string | null;
  response_status: string;
  is_organizer: boolean;
  is_optional: boolean;
  user_id: string | null;
}

export interface AttendeeInput {
  email: string;
  display_name?: string;
  response_status?: string;
  is_organizer?: boolean;
  is_optional?: boolean;
}

interface EventFields {
  calendar_id: string;
  title: string;
  description: string | null;
  location: string | null;
  status: string;
  start_time: string;
  end_time: string;
  start_timezone: string;
  end_timezone: string;
  is_all_day: boolean;
  organizer_email: string | null;
  color: string | null;
  conference: EventConference | null;
  recurrence_master_id: string | null;
  is_corrupted: boolean;
  corruption_reason: string | null;
}

/** One concrete occurrence from `/events/unified`: a single event or one instance of a series. */
export interface EventOccurrence extends EventFields {
  event_id: string;
  is_recurring: boolean;
  recurrence_original_start: string | null;
}

/** A stored event (`/events/:id`); a series is its master row. */
export interface EventRecord extends EventFields {
  id: string;
  organizer_name: string | null;
  recurrence_rule: string | null;
  is_deleted: boolean;
  attendees: EventAttendee[] | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface EventTiming {
  title?: string;
  description?: string;
  location?: string;
  start_time?: string;
  end_time?: string;
  start_timezone?: string;
  end_timezone?: string;
}

export interface EventPatch extends EventTiming {
  status?: string;
  is_all_day?: boolean;
  /** Empty string clears the colour. */
  color?: string;
  /** Empty string clears the rule. */
  recurrence_rule?: string;
}

export interface EventInput extends EventPatch {
  calendar_id: string;
  title: string;
  start_time: string;
  end_time: string;
  attendees?: AttendeeInput[];
}

type Request = (service: 'calendar', path: string, init?: RequestInit) => Promise<Response>;
const segment = encodeURIComponent;
const resource = (prefix: string, id: string) => `/calendar/${prefix}/${segment(id)}`;

export function calendarApi(request: Request) {
  const calendar = (path: string, init?: RequestInit) => request('calendar', path, init);
  return {
    /** Creates the local account and the primary "Personal" calendar when missing, then lists calendars. */
    calendarSetup: (timezone?: string) =>
      calendar('/calendar/setup', body('POST', { timezone })).then(json<{ calendars: CalendarRecord[] }>).then(({ calendars }) => calendars),
    calendarAccounts: () => calendar('/calendar/accounts').then(json<{ accounts: CalendarAccount[] }>).then(({ accounts }) => accounts),
    createCalendarAccount: (input: CalendarAccountInput) => calendar('/calendar/accounts', body('POST', input)).then(json<CalendarAccount>),
    deleteCalendarAccount: (id: string) => calendar(resource('accounts', id), { method: 'DELETE' }).then(discard),
    calendarList: () => calendar('/calendar/calendars').then(json<{ calendars: CalendarRecord[] }>).then(({ calendars }) => calendars),
    createCalendar: (input: CalendarInput) => calendar('/calendar/calendars', body('POST', input)).then(json<CalendarRecord>),
    updateCalendar: (id: string, patch: CalendarPatch) => calendar(resource('calendars', id), body('PATCH', patch)).then(json<CalendarRecord>),
    deleteCalendar: (id: string) => calendar(resource('calendars', id), { method: 'DELETE' }).then(discard),
    /** Occurrences (series expanded) overlapping `[startAfter, endBefore)` on every visible calendar. */
    calendarOccurrences: (startAfter: string, endBefore: string, signal?: AbortSignal) =>
      calendar(`/calendar/events/unified?${new URLSearchParams({ start_after: startAfter, end_before: endBefore })}`, { signal })
        .then(json<{ events: EventOccurrence[]; total: number }>).then(({ events }) => events),
    calendarEvent: (id: string, signal?: AbortSignal) => calendar(resource('events', id), { signal }).then(json<EventRecord>),
    createEvent: (input: EventInput) => calendar('/calendar/events', body('POST', input)).then(json<EventRecord>),
    updateEvent: (id: string, patch: EventPatch) => calendar(resource('events', id), body('PATCH', patch)).then(json<EventRecord>),
    deleteEvent: (id: string) => calendar(resource('events', id), { method: 'DELETE' }).then(discard),
    addEventAttendees: (id: string, attendees: AttendeeInput[]) =>
      calendar(`${resource('events', id)}/attendees`, body('POST', attendees)).then(json<{ attendees: EventAttendee[] }>).then(({ attendees }) => attendees),
    removeEventAttendee: (id: string, attendee: string) =>
      calendar(`${resource('events', id)}/attendees/${segment(attendee)}`, { method: 'DELETE' }).then(discard),
    /** Cancels one occurrence of a series. */
    cancelEventInstance: (id: string, originalStart: string) =>
      calendar(`${resource('events', id)}/cancel-instance`, body('POST', { original_start: originalStart })).then(discard),
    modifyEventInstance: (id: string, originalStart: string, changes: EventTiming) =>
      calendar(`${resource('events', id)}/modify-instance`, body('POST', { original_start: originalStart, ...changes })).then(json<EventRecord>),
    /** "This and following": the series ends before `splitAt` and a new series starts there. */
    splitEventSeries: (id: string, splitAt: string, changes: EventTiming & { new_rrule?: string }) =>
      calendar(`${resource('events', id)}/split-series`, body('POST', { split_at: splitAt, ...changes })).then(json<EventRecord>),
    deleteEventFollowing: (id: string, splitAt: string) =>
      calendar(`${resource('events', id)}/delete-this-and-following`, body('POST', { split_at: splitAt })).then(discard),
  };
}

function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } };
}
function json<T>(response: Response): Promise<T> { return response.json(); }
async function discard(response: Response) { await response.body?.cancel(); }
