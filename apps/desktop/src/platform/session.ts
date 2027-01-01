import { listen } from '@tauri-apps/api/event';
import { invoke, isTauri } from '@tauri-apps/api/core';

export interface Profile {
  id: string;
  full_name: string | null;
  username: string;
  group_memberships?: { group_id: string; role: string }[];
  settings?: { locale?: string | null };
}

export interface Access {
  access_token: string;
  profile: Profile;
  scopes: {
    org_role: string;
    group_ids: string[];
    scopes?: ScopeOption[];
  };
}

export interface ScopeOption {
  scope_type: 'PERSONAL' | 'ORG' | 'GROUP';
  scope_id: string;
  label: string;
}

export type WorkspaceIdentity = Pick<Access, 'profile' | 'scopes'>;

export const desktop = isTauri();

export type SignInMethod = 'google' | 'authelia';

export function signInMethod() {
  return invoke<SignInMethod>('sign_in_method');
}

/** The name of the account that signed in last on this computer. */
export function rememberedAccount() {
  return invoke<string | null>('remembered_account');
}

/** Signs the remembered account back in without the browser, or gives null when only the browser can. */
export function resumeSession() {
  return invoke<Access | null>('resume_session');
}

/** Signs in through the browser. `another` offers a choice of account. */
export function signIn(another = false) {
  return invoke<Access>('sign_in', { another });
}

export function sessionAccess(refresh = false) {
  return invoke<Access | null>('session_access', { refresh });
}

export function signOut() {
  return invoke<void>('sign_out');
}

export function isAccessError(error: unknown) {
  return error === 'account_removed' || error === 'session_expired' || error === 'no_access';
}

export type VaultWarning = 'read' | 'save' | 'cleanup' | null;

export async function watchVault(update: (warning: VaultWarning) => void) {
  let changed = false;
  const stop = await listen<VaultWarning>('vault-warning', ({ payload }) => {
    changed = true;
    update(payload);
  });
  void invoke<VaultWarning>('vault_warning').then((warning) => {
    if (!changed) update(warning);
  }, () => update('read'));
  return stop;
}

export function forgetAccount() {
  return invoke<void>('forget_account');
}
