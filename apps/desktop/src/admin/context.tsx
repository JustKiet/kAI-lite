import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext } from 'react';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import { toast } from '../shell/toast';
import { useText } from '../workspace/text';
import { adminKey, isForbidden, type Directory, type SharedQueries } from './data';
import type { GroupTarget } from './dialogs';
import type { AdminAccess } from './model';

export interface AdminContextValue {
  client: Client;
  identity: WorkspaceIdentity;
  access: AdminAccess;
  dir: Directory;
  shared: SharedQueries;
  /** The signed-in person's user id, as Identity lists them in members. */
  me: string;
  /** Group ids created in this visit, which the Groups table marks "New". */
  fresh: ReadonlySet<string>;
  /** Opens the one dialog for creating, adding under, or renaming a group. */
  openGroup: (target: GroupTarget) => void;
}

export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue {
  const value = useContext(AdminContext);
  if (!value) throw new Error('Admin components render inside <Admin>');
  return value;
}

/**
 * Reports a failed change. A 403 means the roles this window holds are out of date (an administrator changed them while it
 * was open), so it also asks the session to sync again; the screen then shows what the person can now do.
 */
export function useFail() {
  const { client } = useAdmin();
  const cache = useQueryClient();
  const t = useText();
  return useCallback((error: unknown, fallback: string) => {
    if (isForbidden(error)) {
      toast({ tone: 'danger', title: t('ad.err.forbidden.title'), description: t('ad.err.forbidden.short') });
      void client.refreshAccess().then(() => cache.invalidateQueries({ queryKey: adminKey })).catch(() => undefined);
      return;
    }
    toast({ tone: 'danger', title: fallback });
  }, [client, cache, t]);
}

/**
 * Runs a change from a confirmation dialog. A refusal because the roles on this window are out of date is reported once
 * (see `useFail`) and ends the dialog; any other failure is thrown so the dialog stays open and says it failed.
 */
export function useAttempt() {
  const fail = useFail();
  return useCallback(async (run: () => Promise<unknown>, fallback: string) => {
    try {
      await run();
    } catch (error) {
      if (isForbidden(error)) { fail(error, fallback); return; }
      throw error;
    }
  }, [fail]);
}
