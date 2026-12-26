import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Plus, Trash2, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { ApiError } from '../../platform/client';
import type { AdminGroup } from '../../platform/admin';
import { toast } from '../../shell/toast';
import { useText } from '../../workspace/text';
import { useAdmin, useAttempt, useFail } from '../context';
import { useRefreshDirectory, type Place } from '../data';
import { subGroupsOf } from '../model';
import { Confirm, ForbiddenBanner, Panel, SaveBar, SectionHeader } from '../parts';
import { pathFor } from '../routes';

/** The widest a form keeps in the panel, so a name does not stretch across a wide window. */
const fieldWidth = 420;

export function SettingsTab({ place }: { place: Place }) {
  return place.kind === 'org' ? <OrgSettings /> : <GroupSettings groupId={place.id} />;
}

/**
 * The Settings panel: the form and its cards, and the bar for unsaved changes docked under them while there are some. It
 * is built here, and not by Admin, because the bar belongs to this tab alone.
 */
function SettingsPanel({ bar, children }: { bar?: ReactNode; children: ReactNode }) {
  const t = useText();
  const { dir } = useAdmin();
  return (
    <Panel label={t('ad.tab.settings')} footer={bar}>
      <VStack gap={6}>
        {dir.forbidden && <ForbiddenBanner />}
        {children}
      </VStack>
    </Panel>
  );
}

/** The fields of a form that save together: what changed, and what to show in the unsaved-changes bar. */
function useDraft<T extends Record<string, string>>(base: T) {
  const [edits, setEdits] = useState<Partial<T>>({});
  const value = { ...base, ...edits } as T;
  const changed = (Object.keys(base) as (keyof T)[]).filter((key) => edits[key] !== undefined && edits[key] !== base[key]);
  return { value, changed, set: (key: keyof T, next: string) => setEdits((now) => ({ ...now, [key]: next })), reset: () => setEdits({}) };
}

/** A titled note that is not a control: who can change what is on this page. */
function Note({ title, text }: { title: string; text: string }) {
  return (
    <Card>
      <VStack gap={1}>
        <Heading level={3}>{title}</Heading>
        <Text color="secondary">{text}</Text>
      </VStack>
    </Card>
  );
}

/* ---------- a group ---------- */

function GroupSettings({ groupId }: { groupId: string }) {
  const t = useText();
  const navigate = useNavigate();
  const { client, dir, access, openGroup } = useAdmin();
  const refresh = useRefreshDirectory();
  const fail = useFail();
  const group = dir.allGroups.find((item) => item.id === groupId);
  const draft = useDraft({ name: group?.name ?? '', description: group?.description ?? '' });
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  if (!group) return null;

  const subs = subGroupsOf(dir.allGroups, group.id);
  const name = draft.value.name.trim();
  const taken = dir.allGroups.some((item) => item.id !== group.id && item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  const error = !shown ? undefined : !name ? t('ad.group.nameRequired') : name.length > 255 ? t('ad.group.nameLong')
    : taken ? t('ad.group.taken', { name }) : problem;
  const what = draft.changed.map((key) => t(key === 'name' ? 'ad.what.name' : 'ad.what.description')).join(', ');

  async function save() {
    setShown(true);
    setProblem(undefined);
    if (!name || name.length > 255 || taken) return;
    setSaving(true);
    try {
      await client.updateGroup(group!.id, {
        ...(draft.changed.includes('name') ? { name } : {}),
        ...(draft.changed.includes('description') ? { description: draft.value.description.trim() } : {}),
      });
      await refresh();
      draft.reset();
      setShown(false);
      toast({ tone: 'success', title: t('ad.settings.saved', { name }) });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 400) setProblem(t('ad.group.taken', { name }));
      else fail(failure, t('ad.settings.failed'));
    } finally {
      setSaving(false);
    }
  }

  const canAddSub = access.orgAdmin && !group.parent_group_id;

  return (
    <>
      <SettingsPanel bar={draft.changed.length > 0 ? (
        <SaveBar count={draft.changed.length} what={what} saving={saving}
          onDiscard={() => { draft.reset(); setShown(false); setProblem(undefined); }} onSave={() => void save()} />
      ) : undefined}>
        <VStack gap={4} maxWidth={fieldWidth}>
          <TextInput label={t('name')} value={draft.value.name} autoComplete="off"
            onChange={(value) => { draft.set('name', value); setProblem(undefined); }} onEnter={() => void save()}
            status={error ? { type: 'error', message: error } : undefined} />
          <TextInput label={t('description')} value={draft.value.description} autoComplete="off"
            onChange={(value) => draft.set('description', value)} onEnter={() => void save()} />
        </VStack>

        {!group.parent_group_id && (
          <VStack gap={3}>
            <SectionHeader title={t('ad.subgroups.title')} />
            {subs.length > 0 ? (
              <List hasDividers>
                {subs.map((sub) => {
                  const count = dir.groupMembers[sub.id]?.length;
                  return (
                    <ListItem key={sub.id} itemKey={sub.id} label={sub.name}
                      description={count == null ? undefined : <Text type="supporting" color="secondary">{t('ad.members.count', { count })}</Text>}
                      startContent={<Icon icon={Users} color="secondary" />}
                      endContent={<Button label={t('ad.row.edit', { name: sub.name })} variant="ghost" size="sm" onClick={() => openGroup({ kind: 'rename', group: sub })}>{t('ad.edit')}</Button>} />
                  );
                })}
              </List>
            ) : (
              <Text color="secondary">{t('ad.subgroups.none', { name: group.name })}</Text>
            )}
            <HStack gap={3} vAlign="center">
              <Button label={t('ad.subgroup.addLong')} variant="secondary" icon={<Icon icon={Plus} />} isDisabled={!canAddSub}
                onClick={() => openGroup({ kind: 'sub', parent: group })} />
              {!canAddSub && access.orgAdmin === false && <Text type="supporting" color="secondary">{t('ad.subgroups.adminOnly')}</Text>}
            </HStack>
          </VStack>
        )}

        <VStack gap={3}>
          <SectionHeader title={t('ad.group.deleteHeading')} />
          <Card>
            <HStack gap={4} vAlign="center">
              <StackItem size="fill">
                <Text>{access.orgAdmin ? t('ad.group.deleteWhat', { name: group.name }) : t('ad.group.deleteAdminOnly')}</Text>
              </StackItem>
              <StackItem size="static">
                <Button label={t('ad.group.delete')} variant="destructive" icon={<Icon icon={Trash2} />} isDisabled={!access.orgAdmin} onClick={() => setDeleting(true)} />
              </StackItem>
            </HStack>
          </Card>
        </VStack>

        <VStack gap={3}>
          <Note title={t('ad.who.title')} text={t('ad.who.group', { name: group.name })} />
          {access.orgAdmin && <Text type="supporting" color="secondary">{t('ad.settings.orgNote', { org: dir.org?.name ?? t('ad.org') })}</Text>}
        </VStack>
      </SettingsPanel>

      <DeleteGroup group={group} isOpen={deleting} onClose={() => setDeleting(false)}
        onDeleted={() => navigate(pathFor({ kind: 'org' }, 'groups'), { replace: true })} />
    </>
  );
}

function DeleteGroup({ group, isOpen, onClose, onDeleted }: { group: AdminGroup; isOpen: boolean; onClose: () => void; onDeleted: () => void }) {
  const t = useText();
  const attempt = useAttempt();
  const { client, dir } = useAdmin();
  const refresh = useRefreshDirectory();
  const subs = subGroupsOf(dir.allGroups, group.id);
  return (
    <Confirm isOpen={isOpen} onClose={onClose}
      title={t('ad.group.deleteTitle', { name: group.name })} description={t(subs.length ? 'ad.group.deleteTextSub' : 'ad.group.deleteText')}
      confirmLabel={t('ad.group.deleteConfirm')} error={t('ad.group.deleteFailed')}
      onConfirm={() => attempt(async () => {
        await client.deleteGroup(group.id);
        await refresh();
        toast({ tone: 'success', title: t('ad.group.deleted', { name: group.name }) });
        onDeleted();
      }, t('ad.group.deleteFailed'))} />
  );
}

/* ---------- the organization ---------- */

/**
 * The organization's name is the one thing Identity lets an organization admin change; its identifier is fixed when it is
 * created, so it is shown and not editable.
 */
function OrgSettings() {
  const t = useText();
  const { client, dir } = useAdmin();
  const refresh = useRefreshDirectory();
  const fail = useFail();
  const org = dir.org;
  const draft = useDraft({ name: org?.name ?? '' });
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState(false);
  if (!org) return null;
  const name = draft.value.name.trim();
  const error = shown && (!name ? t('ad.org.nameRequired') : name.length > 255 ? t('ad.group.nameLong') : undefined);

  async function save() {
    setShown(true);
    if (!name || name.length > 255) return;
    setSaving(true);
    try {
      await client.renameOrganization(name);
      await refresh();
      draft.reset();
      setShown(false);
      toast({ tone: 'success', title: t('ad.org.renamed', { name }) });
    } catch (failure) {
      fail(failure, t('ad.settings.failed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsPanel bar={draft.changed.length > 0 ? (
      <SaveBar count={draft.changed.length} what={t('ad.what.name')} saving={saving}
        onDiscard={() => { draft.reset(); setShown(false); }} onSave={() => void save()} />
    ) : undefined}>
      <VStack gap={4} maxWidth={fieldWidth}>
        <TextInput label={t('name')} value={draft.value.name} autoComplete="off" onChange={(value) => draft.set('name', value)}
          onEnter={() => void save()} status={error ? { type: 'error', message: error } : undefined} />
        <TextInput label={t('ad.org.identifier')} value={org.slug} isReadOnly description={t('ad.org.identifierText')} />
      </VStack>
      <VStack gap={3}>
        <Note title={t('ad.who.title')} text={t('ad.who.org')} />
        <Text type="supporting" color="secondary">{t('ad.org.note')}</Text>
      </VStack>
    </SettingsPanel>
  );
}
