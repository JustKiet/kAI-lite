import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { create } from 'zustand';
import type { Client } from '../platform/client';
import type { AccountSettings, ConsentGrant, Me, PlaceFields, Preferences } from '../platform/identity';
import { useAccount } from './account';

export const meKey = ['identity', 'me'] as const;
export const settingsKey = ['identity', 'settings'] as const;
export const preferencesKey = ['identity', 'preferences'] as const;

/** Asked about consent in this run of the app, whether the person answered or closed the dialog. */
export const useConsentPrompt = create<{ handled: boolean; setHandled: () => void; reset: () => void }>((set) => ({
  handled: false,
  setHandled: () => set({ handled: true }),
  reset: () => set({ handled: false }),
}));

/** The account's profile. The name it returns is also what the sidebar shows, so another device's rename appears here too. */
export function useMe(client: Client) {
  const me = useQuery({ queryKey: meKey, queryFn: client.me, staleTime: 30_000 });
  useEffect(() => {
    if (me.data) useAccount.getState().setFullName(me.data.full_name);
  }, [me.data]);
  return me;
}

/**
 * Reads the account's language, clock and week start from Identity when a screen that edits them opens, so a change
 * made on another device shows here. The session's cached profile can be older. A read that fails changes nothing.
 */
export function useAccountSettingsSync(client: Client, saving: boolean) {
  const settings = useQuery({ queryKey: settingsKey, queryFn: client.accountSettings, staleTime: 30_000 });
  useEffect(() => {
    // A change being saved is newer than what the read returned.
    if (settings.data && !saving) useAccount.getState().setSettings(settings.data);
  }, [settings.data]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** What the person shares and when they agreed. Values are the ones the assistant may use. */
export function usePreferences(client: Client, enabled = true) {
  return useQuery({ queryKey: preferencesKey, queryFn: client.preferences, staleTime: 30_000, enabled });
}

/** Saves the display name. The name is also laid over the cached session profile, so the sidebar updates at once. */
export function useUpdateProfile(client: Client) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (fullName: string) => client.updateProfile({ full_name: fullName }),
    onSuccess: (me: Me) => {
      queries.setQueryData(meKey, me);
      useAccount.getState().setFullName(me.full_name);
    },
  });
}

/**
 * Saves a language, clock or week start. The change shows at once and is undone when it cannot be saved.
 * Changes run one after another, so the last one chosen is the one that stays.
 */
export function useUpdateAccountSettings(client: Client) {
  const queries = useQueryClient();
  return useMutation({
    scope: { id: 'account-settings' },
    mutationFn: (changes: Partial<AccountSettings>) => client.updateAccountSettings(changes),
    onMutate: (changes) => {
      const before = useAccount.getState().settings;
      if (before) useAccount.getState().setSettings({ ...before, ...changes });
      return { before };
    },
    onSuccess: (saved) => {
      useAccount.getState().setSettings(saved);
      queries.setQueryData(settingsKey, saved);
    },
    onError: (_error, _changes, context) => {
      if (context?.before) useAccount.getState().setSettings(context.before);
    },
  });
}

function usePreferencesMutation<Input>(mutationFn: (input: Input) => Promise<Preferences | void>) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (preferences) => {
      if (preferences) queries.setQueryData(preferencesKey, preferences);
      else void queries.invalidateQueries({ queryKey: preferencesKey });
    },
    // A stale version or a missing consent means what is on screen is out of date: read it again.
    onError: () => void queries.invalidateQueries({ queryKey: preferencesKey }),
  });
}

export const useGrantConsent = (client: Client) => usePreferencesMutation((grant: ConsentGrant) => client.grantConsent(grant));
export const useUpdatePlace = (client: Client) => usePreferencesMutation((changes: PlaceFields) => client.updatePreferences(changes));
export const useRevokeConsent = (client: Client) => usePreferencesMutation(() => client.revokePreferences());
