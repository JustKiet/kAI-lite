import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkspaceIdentity } from '../platform/session';
import { DEFAULT_HOUR_CYCLE, DEFAULT_WEEK_START, firstDayOf, readSettings, useAccount, withAccount } from './account';

const identity = (profile: Partial<WorkspaceIdentity['profile']> = {}): WorkspaceIdentity => ({
  profile: { id: 'member', username: 'linh', full_name: 'Linh Pham', settings: { locale: 'en', week_start: null, hour_cycle: null }, ...profile },
  scopes: { org_role: 'ORG_MEMBER', group_ids: [], scopes: [] },
} as WorkspaceIdentity);

describe('reading settings from the session', () => {
  it('keeps valid values and treats anything else as not chosen', () => {
    expect(readSettings({ locale: 'vi', week_start: 7, hour_cycle: 'h12' })).toEqual({ locale: 'vi', week_start: 7, hour_cycle: 'h12' });
    expect(readSettings({ locale: '', week_start: 0, hour_cycle: 'h24' })).toEqual({ locale: null, week_start: null, hour_cycle: null });
    expect(readSettings({ week_start: 8 }).week_start).toBeNull();
    expect(readSettings({ week_start: 1.5 }).week_start).toBeNull();
    expect(readSettings({ week_start: '1' }).week_start).toBeNull();
    expect(readSettings(undefined)).toEqual({ locale: null, week_start: null, hour_cycle: null });
    expect(readSettings('vi')).toEqual({ locale: null, week_start: null, hour_cycle: null });
  });

  it('turns an ISO weekday into the first-day name the calendar uses', () => {
    expect(firstDayOf(1)).toBe('mon');
    expect(firstDayOf(6)).toBe('sat');
    expect(firstDayOf(7)).toBe('sun');
    expect(firstDayOf(null)).toBe('mon');
    expect(firstDayOf(undefined)).toBe('mon');
    expect(firstDayOf(9)).toBe('mon');
    expect(DEFAULT_WEEK_START).toBe(1);
    expect(DEFAULT_HOUR_CYCLE).toBe('h23');
  });
});

describe('laying saved settings over the cached session profile', () => {
  beforeEach(() => useAccount.getState().seed(undefined));

  it('changes nothing before it is seeded or for another person', () => {
    const signedIn = identity();
    expect(withAccount(signedIn, useAccount.getState())).toBe(signedIn);
    useAccount.getState().seed(identity({ id: 'someone-else' }).profile);
    expect(withAccount(signedIn, useAccount.getState())).toBe(signedIn);
  });

  it('returns the same object while the saved values match the cache', () => {
    const signedIn = identity();
    useAccount.getState().seed(signedIn.profile);
    expect(withAccount(signedIn, useAccount.getState())).toBe(signedIn);
  });

  it('lays a saved language, clock, week start and name over a stale cache', () => {
    const cached = identity();
    useAccount.getState().seed(cached.profile);
    useAccount.getState().setSettings({ locale: 'vi', week_start: 7, hour_cycle: 'h12' });
    useAccount.getState().setFullName('  Linh P.  ');
    const shown = withAccount(cached, useAccount.getState());
    expect(shown).not.toBe(cached);
    expect(shown.profile.full_name).toBe('Linh P.');
    expect(shown.profile.settings).toEqual({ locale: 'vi', week_start: 7, hour_cycle: 'h12' });
    expect(shown.profile.username).toBe('linh');
    expect(shown.scopes).toBe(cached.scopes);
    expect(cached.profile.full_name).toBe('Linh Pham');
  });

  it('shows a cleared display name as no name, so the username is used', () => {
    const cached = identity();
    useAccount.getState().seed(cached.profile);
    useAccount.getState().setFullName('   ');
    expect(withAccount(cached, useAccount.getState()).profile.full_name).toBeNull();
  });

  it('forgets everything on sign-out', () => {
    useAccount.getState().seed(identity().profile);
    useAccount.getState().seed(undefined);
    expect(useAccount.getState()).toMatchObject({ userId: undefined, settings: null, fullName: undefined });
  });

  it('sanitises what the service returns when settings are saved', () => {
    useAccount.getState().seed(identity().profile);
    useAccount.getState().setSettings({ locale: 'vi', week_start: 99, hour_cycle: 'h12' });
    expect(useAccount.getState().settings).toEqual({ locale: 'vi', week_start: null, hour_cycle: 'h12' });
  });
});
