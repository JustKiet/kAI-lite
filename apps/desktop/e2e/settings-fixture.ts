import type { Page } from '@playwright/test';

/**
 * A fake svc-identity behind the Tauri HTTP plugin, using the JSON the Go service returns
 * (services/svc-identity/internal/identity: me.go, preferences.go) and its rules: PATCH /users/me/settings and
 * PUT /me are strict, POST /users/me/consent needs the current version (400 otherwise) and keeps only the values it is
 * sent, PUT /users/me/preferences is refused before any consent (409), DELETE /users/me/preferences returns 204.
 * Every request is recorded on `window.__identity.requests`.
 */
export type ConsentState = 'none' | 'granted' | 'outdated' | 'timezone-only';

export interface SettingsFixtureOptions {
  /** What Identity has stored about consent. */
  consent?: ConsentState;
  /** The member's saved account settings; `null` means "not chosen". */
  settings?: { locale: 'en' | 'vi' | null; week_start: number | null; hour_cycle: 'h12' | 'h23' | null };
  /** Fail the settings and preferences reads until `window.__identity.fail = false`. */
  failReads?: boolean;
  /** Fail every write (PUT, PATCH, POST, DELETE) while `window.__identity.failWrites` is true. */
  failWrites?: boolean;
  /** Refuse the next consent POST with a stale-version error. */
  staleOnce?: boolean;
  /** Sign in as an organization admin who administers one group and belongs to another (the SettingsProfile board). */
  admin?: boolean;
}

export interface RecordedRequest { method: string; path: string; body: Record<string, unknown> | null }

export async function settingsFixture(page: Page, options: SettingsFixtureOptions = {}) {
  await page.addInitScript((config) => {
    type Body = Record<string, unknown>;
    type Response = { status: number; type: string; chunks: string[] };
    const CURRENT = 'v1';
    const offsets: Record<string, number> = { 'Asia/Ho_Chi_Minh': 420, 'Europe/Berlin': 120, 'America/New_York': -240, UTC: 0 };

    let settings = config.settings ?? { locale: null, week_start: null, hour_cycle: null };
    let fullName: string | null = 'Linh Pham';
    const identity = {
      requests: [] as unknown[], fail: Boolean(config.failReads), failWrites: Boolean(config.failWrites), staleOnce: Boolean(config.staleOnce),
      /** While true, the response to every write waits for `__releaseWrites()`: the page is "saving". */
      hold: false, held: [] as (() => void)[],
    };
    Object.assign(window, {
      __identity: identity,
      __releaseWrites: () => { identity.hold = false; for (const go of identity.held.splice(0)) go(); },
      /** Change the member's settings on the server, as another device would. */
      __setServerSettings: (changes: Partial<typeof settings>) => { settings = { ...settings, ...changes }; },
      __setServerName: (name: string | null) => { fullName = name; },
    });

    interface Stored {
      version: string; granted_at: string; categories: { timezone: boolean; location: boolean };
      timezone: string | null; country: string | null; region: string | null; city: string | null; source: 'manual' | 'browser';
    }
    const stored = (): Stored | null => {
      if (config.consent === 'granted') {
        return { version: CURRENT, granted_at: '2026-09-01T02:00:00Z', categories: { timezone: true, location: true },
          timezone: 'Asia/Ho_Chi_Minh', country: 'VN', region: null, city: 'Ho Chi Minh City', source: 'manual' };
      }
      if (config.consent === 'timezone-only') {
        return { version: CURRENT, granted_at: '2026-09-01T02:00:00Z', categories: { timezone: true, location: false },
          timezone: 'Asia/Ho_Chi_Minh', country: null, region: null, city: null, source: 'browser' };
      }
      if (config.consent === 'outdated') {
        return { version: 'v0', granted_at: '2026-03-01T02:00:00Z', categories: { timezone: true, location: true },
          timezone: 'Asia/Ho_Chi_Minh', country: 'VN', region: null, city: 'Ho Chi Minh City', source: 'manual' };
      }
      return null;
    };
    let row = stored();

    /** Values are filtered by the granted categories: this is what the worker sees. */
    const preferences = () => {
      const timezone = row?.categories.timezone ? row.timezone : null;
      const place = row?.categories.location ? row : null;
      return {
        timezone, utc_offset_minutes: timezone ? offsets[timezone] ?? 0 : null,
        country: place?.country ?? null, region: place?.region ?? null, city: place?.city ?? null,
        consent_version: row?.version ?? null, consent_granted_at: row?.granted_at ?? null,
        consent_categories: row ? row.categories : {}, data_source: row?.source ?? null, current_consent_version: CURRENT,
      };
    };

    const orgRole = config.admin ? 'ORG_ADMIN' : 'ORG_MEMBER';
    const groups = config.admin
      ? [{ id: 'finance', label: 'Finance', role: 'GROUP_ADMIN' }, { id: 'operations', label: 'Operations', role: 'MEMBER' }]
      : [{ id: 'group', label: 'Procurement', role: 'MEMBER' }];
    const me = () => ({
      id: 'member', username: 'linh', email: 'linh@northwind.example', organization_id: 'org', org_role: orgRole,
      group_memberships: groups.map((group) => ({ group_id: group.id, role: group.role })), full_name: fullName, date_of_birth: null,
      created_at: '2026-01-05T03:00:00Z', settings,
    });
    const scopes = {
      org_role: orgRole, group_ids: groups.map((group) => group.id),
      scopes: [
        { scope_type: 'PERSONAL', scope_id: 'member', label: 'Personal' },
        ...groups.map((group) => ({ scope_type: 'GROUP', scope_id: group.id, label: group.label })),
        { scope_type: 'ORG', scope_id: 'org', label: 'Northwind' },
      ],
    };

    const active = new Map<number, Response>();
    const writes = new Set<number>();
    let next = 1;

    function route(method: string, url: URL, binary: Uint8Array): Response {
      const path = url.pathname;
      const text = new TextDecoder().decode(binary);
      const body = (): Body => (text ? JSON.parse(text) : {});
      identity.requests.push({ method, path, body: text ? JSON.parse(text) : null });
      const data = (value: unknown, status = 200): Response => ({
        status, type: 'application/json', chunks: status === 204 ? [] : [JSON.stringify(value)],
      });
      const fail = (status: number, detail: unknown) => data({ detail }, status);

      if (path === '/conversations' || path === '/projects') return data([]);
      if (identity.fail && method === 'GET' && path.startsWith('/users/me/')) return fail(503, 'Unavailable');
      if (identity.fail && method === 'GET' && path === '/me') return fail(503, 'Unavailable');
      if (identity.failWrites && method !== 'GET') return fail(503, 'Unavailable');

      if (path === '/me') {
        if (method === 'GET') return data(me());
        const changes = body();
        if (Object.keys(changes).some((key) => !['full_name', 'date_of_birth'].includes(key))) return fail(422, 'Unknown field');
        if (typeof changes.full_name === 'string') fullName = changes.full_name === '' ? null : changes.full_name;
        return data(me());
      }
      if (path === '/users/me/settings') {
        if (method === 'GET') return data(settings);
        const changes = body();
        if (Object.keys(changes).some((key) => !['locale', 'week_start', 'hour_cycle'].includes(key))) return fail(422, 'Unknown field');
        settings = { ...settings, ...changes } as typeof settings;
        return data(settings);
      }
      if (path === '/users/me/preferences') {
        if (method === 'GET') return data(preferences());
        if (method === 'DELETE') { row = null; return data(null, 204); }
        if (!row) return fail(409, 'Consent required');
        const changes = body() as Record<string, string | null>;
        if (row.categories.timezone && 'timezone' in changes) row.timezone = changes.timezone;
        if (row.categories.location) {
          for (const field of ['country', 'region', 'city'] as const) if (field in changes) row[field] = changes[field];
        }
        return data(preferences());
      }
      if (path === '/users/me/consent' && method === 'POST') {
        const grant = body() as {
          version?: string; data_source?: string; categories?: { timezone?: boolean; location?: boolean };
          timezone?: string | null; country?: string | null; region?: string | null; city?: string | null;
        };
        if (identity.staleOnce) { identity.staleOnce = false; return fail(400, 'Stale consent version'); }
        if (grant.version !== CURRENT) return fail(400, 'Stale consent version');
        if (!grant.categories || !['manual', 'browser'].includes(String(grant.data_source))) return fail(422, 'Invalid consent');
        row = {
          version: grant.version, granted_at: '2026-10-05T09:00:00Z',
          categories: { timezone: Boolean(grant.categories.timezone), location: Boolean(grant.categories.location) },
          timezone: grant.timezone ?? null, country: grant.country ?? null, region: grant.region ?? null, city: grant.city ?? null,
          source: grant.data_source as 'manual' | 'browser',
        };
        return data(preferences());
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    }

    // The native session caches the profile it loaded at sign-in and hands that copy to every request, so a saved
    // change must not depend on the session returning fresh values.
    let access = false;
    let cached: ReturnType<typeof me> | undefined;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: Body | Uint8Array, options?: { headers: Record<string, string> }) {
          const result = () => ({ access_token: 'identity-fixture', profile: (cached ??= me()), scopes });
          const rid = Number('rid' in args ? args.rid : 0);
          switch (command) {
            case 'session_access': return access ? result() : null;
            case 'sign_in': access = true; return result();
            case 'sign_out': access = false; cached = undefined; return;
            case 'plugin:http|fetch': {
              const request = JSON.parse(decodeURIComponent(options!.headers['client-config']));
              const requestId = next++;
              active.set(requestId, route(request.method, new URL(request.url), args as Uint8Array));
              if (request.method !== 'GET') writes.add(requestId);
              return requestId;
            }
            case 'plugin:http|fetch_send': {
              if (identity.hold && writes.has(rid)) await new Promise<void>((resolve) => identity.held.push(resolve));
              const response = active.get(rid)!;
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

/** The requests Identity received so far, optionally only one method and path. */
export async function received(page: Page, method?: string, path?: string): Promise<RecordedRequest[]> {
  const all = await page.evaluate(() => (window as unknown as { __identity: { requests: RecordedRequest[] } }).__identity.requests);
  return all.filter((request) => (!method || request.method === method) && (!path || request.path === path));
}
