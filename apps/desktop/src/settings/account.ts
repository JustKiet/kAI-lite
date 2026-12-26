import { useMemo } from 'react';
import { create } from 'zustand';
import type { AccountSettings, HourCycle } from '../platform/identity';
import type { WorkspaceIdentity } from '../platform/session';

/**
 * The account's display settings and display name as the app uses them.
 *
 * The native session caches the profile it loaded at sign-in and refreshes it only with the access token, so
 * something saved in Settings would be overwritten by the next request. This store keeps what the person
 * saved, and `withAccount` lays it over the cached profile once, at the root. Language, the calendar, the
 * sidebar and the greeting then all read the same values.
 */

/** Used until the account chooses: the boards write 24-hour times and start the week on Monday. */
export const DEFAULT_HOUR_CYCLE: HourCycle = 'h23';
export const DEFAULT_WEEK_START = 1;

export type FirstDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
const FIRST_DAYS: FirstDay[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** An ISO weekday (1 is Monday) as the name `@internationalized/date` takes. */
export const firstDayOf = (weekStart: number | null | undefined): FirstDay => FIRST_DAYS[(weekStart ?? DEFAULT_WEEK_START) - 1] ?? 'mon';

/** Reads settings from untrusted JSON: anything that is not valid becomes "not chosen". */
export function readSettings(raw: unknown): AccountSettings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const week = value.week_start;
  return {
    locale: typeof value.locale === 'string' && value.locale ? value.locale : null,
    week_start: typeof week === 'number' && Number.isInteger(week) && week >= 1 && week <= 7 ? week : null,
    hour_cycle: value.hour_cycle === 'h12' || value.hour_cycle === 'h23' ? value.hour_cycle : null,
  };
}

interface AccountState {
  /** Whose values these are. */
  userId: string | undefined;
  /** `null` until seeded. */
  settings: AccountSettings | null;
  /** `undefined` until seeded; `null` is a person with no display name. */
  fullName: string | null | undefined;
  seed: (profile: WorkspaceIdentity['profile'] | undefined) => void;
  setSettings: (settings: AccountSettings) => void;
  setFullName: (name: string | null) => void;
}

export const useAccount = create<AccountState>((set) => ({
  userId: undefined,
  settings: null,
  fullName: undefined,
  seed: (profile) => set(profile
    ? { userId: profile.id, settings: readSettings(profile.settings), fullName: profile.full_name ?? null }
    : { userId: undefined, settings: null, fullName: undefined }),
  setSettings: (settings) => set({ settings: readSettings(settings) }),
  setFullName: (fullName) => set({ fullName: fullName?.trim() || null }),
}));

type Overlay = Pick<AccountState, 'userId' | 'settings' | 'fullName'>;

/** The identity with the saved name and display settings laid over what the session cached. */
export function withAccount(identity: WorkspaceIdentity, account: Overlay): WorkspaceIdentity {
  const { profile } = identity;
  if (account.userId !== profile.id || !account.settings || account.fullName === undefined) return identity;
  const current = readSettings(profile.settings);
  const same = current.locale === account.settings.locale && current.week_start === account.settings.week_start
    && current.hour_cycle === account.settings.hour_cycle && (profile.full_name ?? null) === account.fullName;
  return same ? identity : { ...identity, profile: { ...profile, full_name: account.fullName, settings: account.settings } };
}

/** The identity as the screens should see it. Cheap: the same object comes back while nothing was saved. */
export function useAccountIdentity(identity: WorkspaceIdentity | undefined) {
  const userId = useAccount((state) => state.userId);
  const settings = useAccount((state) => state.settings);
  const fullName = useAccount((state) => state.fullName);
  return useMemo(
    () => (identity ? withAccount(identity, { userId, settings, fullName }) : undefined),
    [identity, userId, settings, fullName],
  );
}

/** What the calendar needs from the account: the clock and the first day of the week. */
export function useCalendarSettings() {
  const hourCycle = useAccount((state) => state.settings?.hour_cycle) ?? DEFAULT_HOUR_CYCLE;
  const weekStart = useAccount((state) => state.settings?.week_start) ?? DEFAULT_WEEK_START;
  return useMemo(() => ({ hourCycle, weekStart, firstDay: firstDayOf(weekStart) }), [hourCycle, weekStart]);
}
