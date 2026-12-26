import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Icon } from '@astryxdesign/core/Icon';
import { Selector } from '@astryxdesign/core/Selector';
import { Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { WorkspaceIdentity } from '../platform/session';
import type { Scope, Visibility } from '../platform/workspace';
import { useUntilExited } from '../shell/exit';
import { scopeNames, useScopes } from './parts';
import { useText } from './text';

export interface WorkspaceProps { identity: WorkspaceIdentity; logOut: () => void }

export function scopeText(t: ReturnType<typeof useText>, identity: WorkspaceIdentity, scope: Scope) {
  return scopeNames(t, identity).label(scope);
}

/** "Visible to" as a select: only me, the organization (admins), and the groups the person manages. */
export function ScopePicker({ identity, scope, change, label, description, isDisabled, width }: {
  identity: WorkspaceIdentity; scope: Scope; change: (scope: Scope) => void;
  label?: string; description?: string; isDisabled?: boolean; width?: number | string;
}) {
  const t = useText();
  const names = useScopes(identity);
  const admin = identity.scopes.org_role === 'ORG_ADMIN';
  const groups = (identity.scopes.scopes ?? []).filter((item) => item.scope_type === 'GROUP' && (admin ||
    identity.profile.group_memberships?.some((membership) => membership.group_id === item.scope_id && membership.role === 'GROUP_ADMIN')));
  const options = [
    { value: 'PERSONAL', label: t('ws.scope.personal') },
    ...(admin ? [{ value: 'ORG', label: t('ws.scope.org', { name: names.org }) }] : []),
    ...groups.map((item) => ({ value: item.scope_id, label: t('ws.scope.group', { name: item.label }) })),
  ];
  return (
    <Selector label={label ?? t('visibility')} description={description} options={options} width={width}
      startIcon={scope.visibility === 'GROUP' ? <Icon icon={Users} /> : undefined}
      isDisabled={isDisabled} value={scope.visibility === 'GROUP' ? scope.group_id || '' : scope.visibility}
      onChange={(value) => change(value === 'PERSONAL' || value === 'ORG' ? { visibility: value } : { visibility: 'GROUP', group_id: value })} />
  );
}

/**
 * A confirmation that names the item, says what goes with it and repeats the verb on its button. A failure is
 * shown in place of the consequence. Astryx keeps a closed dialog's content in the page, so this one is
 * mounted only while it is open (and leaving).
 */
export function DeleteDialog({ isOpen, onClose, label, name, body, remove }: {
  isOpen: boolean; onClose: () => void; label: string; name: string; body: string; remove: () => Promise<void>;
}) {
  const t = useText();
  const present = useUntilExited(isOpen, 240);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { if (isOpen) setFailed(false); }, [isOpen]);
  if (!present) return null;

  async function confirm() {
    setPending(true);
    setFailed(false);
    try {
      await remove();
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog
      isOpen={isOpen}
      onOpenChange={(next) => { if (!next && !pending) onClose(); }}
      title={t('workspaceConfirmDelete', { name })}
      description={failed ? t('updateFailed') : body}
      cancelLabel={t('cancel')}
      actionLabel={label}
      isActionLoading={pending}
      onAction={() => void confirm()}
    />
  );
}

export const personalScope: { visibility: Visibility } = { visibility: 'PERSONAL' };

/** A dialog or a confirmation is open: a shortcut such as Ctrl+S stays quiet under it. */
export const dialogOpen = () => document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]') !== null;
