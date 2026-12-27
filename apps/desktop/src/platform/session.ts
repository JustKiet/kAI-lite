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

export function signIn() {
  return invoke<Access>('sign_in');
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
