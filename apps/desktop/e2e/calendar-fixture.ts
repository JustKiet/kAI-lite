import type { Page } from '@playwright/test';

/**
 * A fake svc-calendar behind the Tauri HTTP plugin, using the JSON the Go
 * service returns (services/svc-calendar/internal/calendar): the
 * `{ calendars }` / `{ accounts }` / `{ events, total }` envelopes, occurrences
 * with `event_id`, offsets written in the event's own zone, 204 on delete.
 * Every request is recorded on `window.__calendar.requests`.
 */
export interface CalendarFixtureOptions {
  /** Start with no account or calendar, as before /calendar/setup. */
  empty?: boolean;
  /** Fail `/events/unified` until `window.__calendar.failEvents = false`. */
  failEvents?: boolean;
  /** Fail `GET /calendars` until `window.__calendar.failCalendars = false`. */
  failCalendars?: boolean;
  /** Keep the answer to `/events/unified` waiting until `window.__calendar.holdEvents = false`: the loading state. */
  holdEvents?: boolean;
  /** Refuse every write (POST, PATCH, DELETE) with a 500 until `window.__calendar.failWrites = false`. */
  failWrites?: boolean;
  /** The language in the member's profile. */
  locale?: 'en' | 'vi';
}

export interface RecordedRequest { method: string; path: string; query: Record<string, string>; body: Record<string, unknown> | unknown[] | null }

export async function calendarFixture(page: Page, options: CalendarFixtureOptions = {}) {
  await page.addInitScript((config) => {
    type Body = Record<string, unknown>;
    type Row = Body & { id: string };
    const zone = 'Asia/Ho_Chi_Minh';
    const profile = { id: 'member', username: 'amy', full_name: 'Amy Le', settings: { locale: config.locale ?? 'en' } };
    const scopes = { org_role: 'ORG_MEMBER', group_ids: [], scopes: [{ scope_type: 'PERSONAL', scope_id: 'member', label: 'Personal' }] };
    const stamp = '2026-09-01T02:00:00+00:00';

    const account = {
      id: 'acc-local', user_id: 'member', provider: 'local', provider_account_id: 'local-member', account_email: 'amy@northwind.example',
      token_expires_at: null, scopes: null, is_active: true, last_error: null, created_at: stamp, updated_at: stamp,
    };
    const calendar = (id: string, name: string, color: string, extra: Body = {}) => ({
      id, account_id: 'acc-local', name, description: null, color, timezone: zone, access_role: 'owner', is_primary: false,
      is_visible: true, sync_status: 'idle', last_synced_at: null, created_at: stamp, updated_at: stamp, ...extra,
    });
    let accounts: Row[] = config.empty ? [] : [account];
    let calendars: Row[] = config.empty ? [] : [
      calendar('cal-personal', 'Personal', 'teal', { is_primary: true }),
      calendar('cal-work', 'Work', 'blue-2'),
      calendar('cal-rota', 'Team rota', 'blue-1', { is_visible: false, timezone: 'Europe/Berlin' }),
      calendar('cal-holidays', 'Holidays', 'graphite'),
    ] as Row[];

    // Wall times in Asia/Ho_Chi_Minh (+07:00). October 2026: the 9th is a Friday.
    const at = (day: number, hour = 0, minute = 0, month = 10) =>
      `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+07:00`;
    interface Seed { id: string; calendar: string; title: string; start: string; end: string; location?: string; allDay?: boolean; color?: string; rule?: string; original?: string }
    const seeds: Seed[] = [
      { id: 'ev-q4', calendar: 'cal-work', title: 'Q4 pricing review', start: at(5, 13), end: at(5, 14, 30), location: 'Room 4B' },
      { id: 'ev-supplier', calendar: 'cal-work', title: 'Supplier call — Halden', start: at(6, 10, 30), end: at(6, 11, 30) },
      { id: 'ev-minh', calendar: 'cal-work', title: '1:1 with Minh', start: at(6, 15), end: at(6, 16) },
      { id: 'ev-critique', calendar: 'cal-work', title: 'Design critique: onboarding flow', start: at(7, 14), end: at(7, 16), location: 'Studio' },
      { id: 'ev-demo', calendar: 'cal-work', title: 'Vendor demo', start: at(8, 11), end: at(8, 12) },
      { id: 'ev-dentist', calendar: 'cal-personal', title: 'Dentist', start: at(8, 11, 30), end: at(8, 12, 30), color: 'blue-3' },
      { id: 'ev-review', calendar: 'cal-work', title: 'Weekly review', start: at(9, 15), end: at(9, 16) },
      { id: 'ev-run', calendar: 'cal-personal', title: 'Run club', start: at(10, 8), end: at(10, 9, 30), location: 'River park' },
      { id: 'ev-offsite-prep', calendar: 'cal-work', title: 'Offsite prep', start: at(7), end: at(9), allDay: true },
      { id: 'ev-arcadia', calendar: 'cal-holidays', title: 'Arcadia renewal', start: at(16), end: at(17), allDay: true },
      { id: 'ev-board', calendar: 'cal-work', title: 'Board prep', start: at(14, 9), end: at(14, 10) },
      { id: 'ev-migration', calendar: 'cal-work', title: 'Data migration window', start: at(19, 22), end: at(20, 2) },
      { id: 'ev-offsite', calendar: 'cal-work', title: 'Team offsite', start: at(29), end: at(30), allDay: true, color: 'blue-1' },
    ];
    // The master of a daily weekday series, kept as one record; its occurrences are expanded below like the service does.
    const standup = {
      id: 'ev-standup', calendar_id: 'cal-work', title: 'Standup', location: 'Room 2A', start_time: at(5, 9), end_time: at(5, 9, 15),
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    };

    const eventFields = (seed: Seed) => ({
      calendar_id: seed.calendar, title: seed.title, description: null, location: seed.location ?? null, status: 'confirmed',
      start_time: seed.start, end_time: seed.end, start_timezone: zone, end_timezone: zone, is_all_day: Boolean(seed.allDay),
      organizer_email: null, color: seed.color ?? null, conference: null, recurrence_master_id: null, is_corrupted: false, corruption_reason: null,
    });
    const events = new Map<string, Row>();
    for (const seed of seeds) {
      events.set(seed.id, {
        id: seed.id, ...eventFields(seed), organizer_name: null, recurrence_rule: null, is_deleted: false, attendees: [], created_at: stamp, updated_at: stamp,
      });
    }
    events.set(standup.id, {
      id: standup.id, ...eventFields({ id: standup.id, calendar: standup.calendar_id, title: standup.title, start: standup.start_time, end: standup.end_time, location: standup.location }),
      organizer_name: null, recurrence_rule: standup.recurrence_rule, is_deleted: false, created_at: stamp, updated_at: stamp,
      attendees: [{ id: 'att-1', event_id: standup.id, email: 'minh@northwind.example', display_name: 'Minh Nguyen', response_status: 'needs_action', is_organizer: false, is_optional: false, user_id: null }],
    });
    const cancelled = new Set<string>();

    const state = { requests: [] as unknown[], failEvents: Boolean(config.failEvents), failCalendars: Boolean(config.failCalendars), holdEvents: Boolean(config.holdEvents), failWrites: Boolean(config.failWrites), created: 0 };
    Object.assign(window, { __calendar: state });

    const ms = (iso: string) => Date.parse(iso);
    const occurrenceOf = (row: Row, extra: Body) => ({
      calendar_id: row.calendar_id, title: row.title, description: row.description ?? null, location: row.location ?? null,
      status: row.status ?? 'confirmed', start_time: row.start_time, end_time: row.end_time, start_timezone: row.start_timezone,
      end_timezone: row.end_timezone, is_all_day: row.is_all_day, organizer_email: null, color: row.color ?? null, conference: null,
      recurrence_master_id: row.recurrence_master_id ?? null, is_corrupted: false, corruption_reason: null, ...extra,
    });
    /** `/events/unified`: single events overlapping the window, plus the weekday series expanded. */
    function occurrences(from: number, to: number) {
      const result: Body[] = [];
      for (const row of events.values()) {
        if (row.is_deleted || !calendars.some((item) => item.id === row.calendar_id && item.is_visible)) continue;
        if (!row.recurrence_rule) {
          if (ms(row.end_time as string) > from && ms(row.start_time as string) < to) {
            result.push(occurrenceOf(row, { event_id: row.id, is_recurring: false, recurrence_original_start: null }));
          }
          continue;
        }
        const first = ms(row.start_time as string);
        const length = ms(row.end_time as string) - first;
        for (let offset = 0; offset < 120; offset += 1) {
          const start = first + offset * 86_400_000;
          const weekday = new Date(start + 7 * 3_600_000).getUTCDay();
          if (weekday === 0 || weekday === 6) continue;
          const startIso = `${new Date(start + 7 * 3_600_000).toISOString().slice(0, 19)}+07:00`;
          const endIso = `${new Date(start + length + 7 * 3_600_000).toISOString().slice(0, 19)}+07:00`;
          if (cancelled.has(`${row.id}@${startIso}`)) continue;
          if (start + length > from && start < to) {
            result.push(occurrenceOf(row, {
              start_time: startIso, end_time: endIso, recurrence_master_id: row.id,
              event_id: row.id, is_recurring: true, recurrence_original_start: startIso,
            }));
          }
        }
      }
      return result.sort((a, b) => ms(a.start_time as string) - ms(b.start_time as string) || String(a.event_id).localeCompare(String(b.event_id)));
    }

    type Response = { status: number; type: string; chunks: string[]; hold?: boolean };
    const active = new Map<number, Response>();
    let next = 1;

    function route(method: string, url: URL, binary: Uint8Array): Response {
      const path = url.pathname;
      const query = Object.fromEntries(url.searchParams.entries());
      const text = new TextDecoder().decode(binary);
      const payload = text ? JSON.parse(text) : null;
      state.requests.push({ method, path, query, body: payload });
      const data = (value: unknown, status = 200): Response => ({
        status, type: 'application/json', chunks: status === 204 ? [] : [JSON.stringify(value)],
      });
      const error = (detail: string, status: number) => data({ detail }, status);
      if (state.failWrites && method !== 'GET') return error('Calendar service request failed', 500);

      if (path === '/calendar/setup') {
        if (!accounts.length) accounts = [account as Row];
        if (!calendars.length) calendars = [calendar('cal-personal', 'Personal', 'teal', { is_primary: true, timezone: payload?.timezone ?? 'UTC' }) as Row];
        return data({ calendars });
      }
      if (path === '/calendar/accounts') return method === 'GET' ? data({ accounts }) : error('not supported', 405);
      const accountPath = path.match(/^\/calendar\/accounts\/([^/]+)$/);
      if (accountPath && method === 'DELETE') {
        accounts = accounts.filter((item) => item.id !== accountPath[1]);
        calendars = calendars.filter((item) => item.account_id !== accountPath[1]);
        return data(null, 204);
      }
      if (path === '/calendar/calendars') {
        if (method === 'GET') return state.failCalendars ? error('Calendar service request failed', 503) : data({ calendars });
        const created = calendar(`cal-new-${++state.created}`, payload.name, payload.color ?? 'blue-2', { account_id: payload.account_id, timezone: payload.timezone ?? 'UTC' }) as Row;
        calendars.push(created);
        return data(created, 201);
      }
      const calendarPath = path.match(/^\/calendar\/calendars\/([^/]+)$/);
      if (calendarPath) {
        const row = calendars.find((item) => item.id === calendarPath[1]);
        if (!row) return error('Calendar not found', 404);
        if (method === 'DELETE') {
          calendars = calendars.filter((item) => item !== row);
          return data(null, 204);
        }
        if (method === 'PATCH') Object.assign(row, payload);
        return data(row);
      }
      if (path === '/calendar/events/unified') {
        if (state.failEvents) return error('Calendar service request failed', 500);
        const list = occurrences(ms(query.start_after), ms(query.end_before));
        return { ...data({ events: list, total: list.length }), hold: state.holdEvents };
      }
      if (path === '/calendar/events' && method === 'POST') {
        if (!payload.calendar_id || !payload.title || !payload.start_time || !payload.end_time) return error('calendar_id, title, start_time and end_time are required', 422);
        const id = `ev-new-${++state.created}`;
        const attendees = ((payload.attendees ?? []) as Body[]).map((item, index) => ({
          id: `att-new-${index}`, event_id: id, email: item.email, display_name: item.display_name ?? null, response_status: 'needs_action',
          is_organizer: false, is_optional: false, user_id: null,
        }));
        const record: Row = {
          id, calendar_id: payload.calendar_id, title: payload.title, description: payload.description ?? null, location: payload.location ?? null,
          status: 'confirmed', start_time: payload.start_time, end_time: payload.end_time, start_timezone: payload.start_timezone ?? zone,
          end_timezone: payload.end_timezone ?? zone, is_all_day: Boolean(payload.is_all_day), organizer_email: null, color: payload.color || null,
          conference: null, recurrence_master_id: null, is_corrupted: false, corruption_reason: null, organizer_name: null,
          recurrence_rule: payload.recurrence_rule || null, is_deleted: false, attendees, created_at: stamp, updated_at: stamp,
        };
        events.set(id, record);
        return data(record, 201);
      }
      const eventPath = path.match(/^\/calendar\/events\/([^/]+)$/);
      if (eventPath) {
        const row = events.get(eventPath[1]);
        if (!row || row.is_deleted) return error('Event not found', 404);
        if (method === 'DELETE') {
          row.is_deleted = true;
          return data(null, 204);
        }
        if (method === 'PATCH') {
          Object.assign(row, payload);
          if (payload.recurrence_rule === '') row.recurrence_rule = null;
        }
        return data(row);
      }
      const attendeesPath = path.match(/^\/calendar\/events\/([^/]+)\/attendees(?:\/([^/]+))?$/);
      if (attendeesPath) {
        const row = events.get(attendeesPath[1]);
        if (!row) return error('Event not found', 404);
        const list = (row.attendees ?? []) as Body[];
        if (method === 'POST') {
          const added = (payload as Body[]).map((item, index) => ({
            id: `att-added-${state.created++}-${index}`, event_id: row.id, email: item.email, display_name: item.display_name ?? null,
            response_status: 'needs_action', is_organizer: false, is_optional: false, user_id: null,
          }));
          row.attendees = [...list, ...added];
          return data({ attendees: added }, 201);
        }
        if (method === 'DELETE') {
          row.attendees = list.filter((item) => item.id !== attendeesPath[2]);
          return data(null, 204);
        }
        return data({ attendees: list });
      }
      const action = path.match(/^\/calendar\/events\/([^/]+)\/(cancel-instance|modify-instance|split-series|delete-this-and-following)$/);
      if (action) {
        const row = events.get(action[1]);
        if (!row) return error('Event not found', 404);
        if (action[2] === 'cancel-instance') {
          cancelled.add(`${row.id}@${payload.original_start}`);
          return data(null, 204);
        }
        if (action[2] === 'delete-this-and-following') return data(null, 204);
        return data(row, 201);
      }
      return error(`Unexpected request: ${method} ${path}`, 404);
    }

    let signedIn = false;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: Body | Uint8Array, invokeOptions?: { headers: Record<string, string> }) {
          const result = () => ({ access_token: 'calendar-fixture', profile, scopes });
          const rid = Number('rid' in args ? args.rid : 0);
          switch (command) {
            case 'session_access': return signedIn ? result() : null;
            case 'sign_in': signedIn = true; return result();
            case 'sign_out': signedIn = false; return;
            case 'plugin:http|fetch': {
              const request = JSON.parse(decodeURIComponent(invokeOptions!.headers['client-config']));
              const requestId = next++;
              const url = new URL(request.url);
              const response = url.port === '8005' ? route(request.method, url, args as Uint8Array)
                : (url.pathname === '/conversations' || url.pathname === '/projects') ? { status: 200, type: 'application/json', chunks: ['[]'] }
                  : { status: 404, type: 'application/json', chunks: ['{"detail":"unexpected"}'] };
              active.set(requestId, response);
              return requestId;
            }
            case 'plugin:http|fetch_send': {
              const response = active.get(rid)!;
              while (response.hold && state.holdEvents && active.has(rid)) await new Promise((resolve) => setTimeout(resolve, 20));
              return { rid, status: response.status, statusText: 'Fixture', headers: [['content-type', response.type]] };
            }
            case 'plugin:http|fetch_read_body': {
              const chunk = active.get(rid)?.chunks.shift();
              if (chunk == null) active.delete(rid);
              return chunk == null ? [1] : [...new TextEncoder().encode(chunk), 0];
            }
            case 'plugin:http|fetch_cancel':
            case 'plugin:http|fetch_cancel_body': active.delete(rid); return;
            default: throw new Error(`Unexpected command ${command}`);
          }
        },
      },
    });
  }, options);
}

/** Requests the fake service saw, oldest first. */
export async function calendarRequests(page: Page): Promise<RecordedRequest[]> {
  return page.evaluate(() => (window as unknown as { __calendar: { requests: RecordedRequest[] } }).__calendar.requests);
}
