/**
 * svc-identity REST for the signed-in person: profile, display settings, and the consent for sharing a time
 * zone and an approximate location. The shapes mirror services/svc-identity/internal/identity
 * (me.go, preferences.go). Identity answers errors as `{ detail: string | { code, message } }`.
 */

export type HourCycle = 'h12' | 'h23';

/** Account display settings. `null` means "not chosen": the app follows the device and its language. */
export interface AccountSettings {
  /** A BCP 47 tag such as `en` or `vi-VN`. */
  locale: string | null;
  /** ISO weekday: 1 is Monday and 7 is Sunday. */
  week_start: number | null;
  hour_cycle: HourCycle | null;
}

/** `GET /me` and `PUT /me`. */
export interface Me {
  id: string;
  username: string;
  email?: string | null;
  full_name: string | null;
  date_of_birth?: string | null;
  organization_id?: string | null;
  org_role?: string | null;
  created_at?: string | null;
  settings?: Partial<AccountSettings> | null;
}

export type ConsentCategory = 'timezone' | 'location';
export type ConsentCategories = Partial<Record<ConsentCategory, boolean>>;
export type DataSource = 'manual' | 'browser';

/**
 * `GET /users/me/preferences`. Values are already filtered by the granted categories: this is what the
 * worker may be told. Without a recorded choice `consent_version` is null and `consent_categories` is empty.
 */
export interface Preferences {
  timezone: string | null;
  utc_offset_minutes: number | null;
  country: string | null;
  region: string | null;
  city: string | null;
  consent_version: string | null;
  consent_granted_at: string | null;
  consent_categories: ConsentCategories;
  data_source: DataSource | null;
  current_consent_version: string;
}

/** The place fields, as `PUT /users/me/preferences` and `POST /users/me/consent` take them. `null` clears one. */
export interface PlaceFields {
  timezone?: string | null;
  country?: string | null;
  region?: string | null;
  city?: string | null;
}

/**
 * `POST /users/me/consent`. A grant replaces what is stored: a place field that is left out is cleared, so
 * keep sending the values that stay. Values for a category that is not granted are dropped by the service.
 */
export interface ConsentGrant extends PlaceFields {
  /** Must equal `current_consent_version`, or the service answers 400 "Stale consent version". */
  version: string;
  data_source: DataSource;
  categories: { timezone: boolean; location: boolean };
}

type Request = (service: 'identity', path: string, init?: RequestInit) => Promise<Response>;

export function identityApi(request: Request) {
  const identity = (path: string, init?: RequestInit) => request('identity', path, init);
  return {
    me: () => identity('/me').then(json<Me>),
    /** `full_name: ''` clears the name. Username and email belong to the sign-in provider. */
    updateProfile: (changes: { full_name?: string }) => identity('/me', body('PUT', changes)).then(json<Me>),
    accountSettings: () => identity('/users/me/settings').then(json<AccountSettings>),
    /** Only the fields sent change and `null` clears one. The service rejects fields it does not know. */
    updateAccountSettings: (changes: Partial<AccountSettings>) =>
      identity('/users/me/settings', body('PATCH', changes)).then(json<AccountSettings>),
    preferences: () => identity('/users/me/preferences').then(json<Preferences>),
    grantConsent: (grant: ConsentGrant) => identity('/users/me/consent', body('POST', grant)).then(json<Preferences>),
    /** Answers 409 until a consent has been granted. */
    updatePreferences: (changes: PlaceFields) => identity('/users/me/preferences', body('PUT', changes)).then(json<Preferences>),
    /** Deletes the stored values and the recorded choice; the service keeps a log entry that it was revoked. */
    revokePreferences: () => identity('/users/me/preferences', { method: 'DELETE' }).then(discard),
  };
}

function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } };
}
function json<T>(response: Response): Promise<T> { return response.json(); }
async function discard(response: Response) { await response.body?.cancel(); }
