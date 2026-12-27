import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxList, CheckboxListItem } from '@astryxdesign/core/CheckboxList';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { ScrollableArea } from '@astryxdesign/core/ScrollableArea';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMutation } from '@tanstack/react-query';
import { Mail, Search } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../platform/client';
import type { AdminGroup, OrgMember } from '../platform/admin';
import { useUntilExited } from '../shell/exit';
import { toast } from '../shell/toast';
import { useText } from '../workspace/text';
import { useAdmin, useFail } from './context';
import { useRefreshDirectory } from './data';
import { groupPath, groupRows, personName } from './model';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const status = (error: unknown) => error instanceof ApiError ? error.status : undefined;

/** The Cancel and the primary button every form in this file ends with. */
function FormFooter({ pending, onCancel, children }: { pending: boolean; onCancel: () => void; children: ReactNode }) {
  const t = useText();
  return (
    <LayoutFooter>
      <HStack gap={2} hAlign="end">
        <Button label={t('cancel')} variant="secondary" isDisabled={pending} onClick={onCancel} />
        {children}
      </HStack>
    </LayoutFooter>
  );
}

/* ---------- invite ---------- */

/** Mounted only while it is open (and leaving): Astryx keeps a closed dialog's content in the page, and the form starts empty each time. */
export function InviteDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const present = useUntilExited(isOpen, 240);
  return present ? <InviteForm isOpen={isOpen} onClose={onClose} /> : null;
}

/**
 * Invitations grant a role and groups the first time that email signs in. They do not create sign-in accounts:
 * The identity provider manages those accounts, so the board's "Create their sign-in account" switch is shown off and says why.
 */
function InviteForm({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const t = useText();
  const { client, dir } = useAdmin();
  const refresh = useRefreshDirectory();
  const fail = useFail();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('MEMBER');
  const [groups, setGroups] = useState<string[]>([]);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string>();
  const address = email.trim();
  const lower = address.toLocaleLowerCase();

  const rows = useMemo(() => groupRows(dir.allGroups), [dir.allGroups]);
  const duplicate = dir.members.some((member) => member.status === 'active' && member.email?.toLocaleLowerCase() === lower) ? 'ad.invite.member'
    : dir.invitations.some((item) => item.email.toLocaleLowerCase() === lower) ? 'ad.invite.pending' : undefined;
  const error = !shown ? undefined : !address ? t('ad.invite.emailRequired') : !emailPattern.test(address) ? t('ad.invite.emailInvalid')
    : duplicate ? t(duplicate, { email: address }) : problem;

  const invite = useMutation({
    mutationFn: () => client.invite({ email: address, role: role as 'MEMBER' | 'ORG_ADMIN', group_ids: groups }),
    onSuccess: async () => {
      await refresh();
      toast({ tone: 'success', title: t('ad.invite.done', { email: address }), description: t('ad.invite.doneText') });
      onClose();
    },
    onError: (failure) => {
      const code = status(failure);
      if (code === 403) { fail(failure, t('ad.invite.failed')); onClose(); return; }
      setProblem(code === 400 ? t('ad.invite.refused', { email: address }) : code === 422 ? t('ad.invite.emailInvalid') : t('ad.invite.failed'));
      setShown(true);
    },
  });

  function submit() {
    if (invite.isPending) return;
    setShown(true);
    setProblem(undefined);
    if (!emailPattern.test(address) || duplicate) return;
    invite.mutate();
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(next) => { if (!next && !invite.isPending) onClose(); }} purpose="form" width={464}>
      <Layout
        header={<DialogHeader title={t('ad.invite.title')} subtitle={t('ad.invite.text')} onOpenChange={(next) => { if (!next && !invite.isPending) onClose(); }} />}
        content={(
          <LayoutContent>
            <VStack gap={4}>
              <TextInput label={t('ad.invite.email')} type="email" hasAutoFocus autoComplete="off" inputMode="email"
                startIcon={<Icon icon={Mail} />} value={email} onChange={(value) => { setEmail(value); setProblem(undefined); }}
                status={error ? { type: 'error', message: error } : undefined}
                onBlur={() => { if (address) setShown(true); }} onEnter={submit} />
              <Selector label={t('ad.invite.role')} value={role} onChange={setRole} options={[
                { value: 'MEMBER', label: t('ad.role.member') },
                { value: 'ORG_ADMIN', label: t('ad.role.orgAdmin') },
              ]} />
              {rows.length > 0 && (
                <CheckboxList label={t('ad.invite.groups')} value={groups} onChange={setGroups}>
                  {rows.map(({ group }) => <CheckboxListItem key={group.id} value={group.id} label={groupPath(dir.allGroups, group.id)} />)}
                </CheckboxList>
              )}
              <Switch label={t('ad.invite.account')} value={false} isDisabled onChange={() => undefined} description={t('ad.invite.accountWhy')} />
            </VStack>
          </LayoutContent>
        )}
        footer={(
          <FormFooter pending={invite.isPending} onCancel={onClose}>
            <Button label={t('ad.invite.send')} variant="primary" isLoading={invite.isPending} onClick={submit} />
          </FormFooter>
        )}
      />
    </Dialog>
  );
}

/* ---------- create, sub-group and rename ---------- */

export type GroupTarget =
  | { kind: 'create' }
  | { kind: 'sub'; parent: AdminGroup }
  | { kind: 'rename'; group: AdminGroup };

export function GroupDialog({ target, onClose, onDone }: { target?: GroupTarget; onClose: () => void; onDone?: (group: AdminGroup) => void }) {
  // The title and the form keep what they were about while the dialog leaves.
  const last = useRef(target);
  if (target) last.current = target;
  const present = useUntilExited(Boolean(target), 240);
  const shown = target ?? last.current;
  if (!present || !shown) return null;
  return <GroupForm key={shown.kind === 'rename' ? shown.group.id : shown.kind} target={shown} isOpen={Boolean(target)} onClose={onClose} onDone={onDone} />;
}

function GroupForm({ target, isOpen, onClose, onDone }: { target: GroupTarget; isOpen: boolean; onClose: () => void; onDone?: (group: AdminGroup) => void }) {
  const t = useText();
  const { client, dir } = useAdmin();
  const refresh = useRefreshDirectory();
  const fail = useFail();
  const existing = target.kind === 'rename' ? target.group : undefined;
  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string>();
  const label = name.trim();
  // Identity treats names as unique whatever their case, so say so before asking.
  const taken = dir.allGroups.some((group) => group.id !== existing?.id && group.name.toLocaleLowerCase() === label.toLocaleLowerCase());
  const error = !shown ? undefined : !label ? t('ad.group.nameRequired') : label.length > 255 ? t('ad.group.nameLong')
    : taken ? t('ad.group.taken', { name: label }) : problem;
  const title = target.kind === 'create' ? t('ad.group.newTitle') : target.kind === 'sub'
    ? t('ad.group.subTitle', { name: target.parent.name }) : t('ad.group.renameTitle', { name: target.group.name });

  const save = useMutation({
    mutationFn: async () => {
      const text = description.trim();
      if (existing) return client.updateGroup(existing.id, { name: label, description: text });
      return client.createGroup({ name: label, description: text || undefined, parent_group_id: target.kind === 'sub' ? target.parent.id : undefined });
    },
    onSuccess: async (group) => {
      await refresh();
      toast({
        tone: 'success',
        title: existing ? t('ad.group.renamed', { name: group.name })
          : target.kind === 'sub' ? t('ad.group.createdIn', { name: group.name, parent: target.parent.name }) : t('ad.group.created', { name: group.name }),
      });
      onClose();
      onDone?.(group);
    },
    onError: (failure) => {
      const code = status(failure);
      if (code === 403) { fail(failure, t('ad.group.failed')); onClose(); return; }
      setProblem(code === 400 ? t('ad.group.taken', { name: label }) : t('ad.group.failed'));
      setShown(true);
    },
  });

  function submit() {
    if (save.isPending) return;
    setShown(true);
    setProblem(undefined);
    if (!label || label.length > 255 || taken) return;
    save.mutate();
  }

  return (
    <Dialog isOpen={isOpen} onOpenChange={(next) => { if (!next && !save.isPending) onClose(); }} purpose="form" width={464}>
      <Layout
        header={(
          <DialogHeader title={title} subtitle={target.kind === 'rename' ? t('ad.group.renameText') : t('ad.group.newText')}
            onOpenChange={(next) => { if (!next && !save.isPending) onClose(); }} />
        )}
        content={(
          <LayoutContent>
            <VStack gap={4}>
              <TextInput label={t('name')} hasAutoFocus autoComplete="off" value={name}
                onChange={(value) => { setName(value); setProblem(undefined); }} onEnter={submit}
                status={error ? { type: 'error', message: error } : undefined} />
              <TextArea label={t('description')} rows={3} value={description} onChange={setDescription} description={t('ad.group.descriptionHint')} />
            </VStack>
          </LayoutContent>
        )}
        footer={(
          <FormFooter pending={save.isPending} onCancel={onClose}>
            <Button label={t(existing ? 'save' : 'ad.group.create')} variant="primary" isLoading={save.isPending} onClick={submit} />
          </FormFooter>
        )}
      />
    </Dialog>
  );
}

/* ---------- add a member to a group ---------- */

/** Mounted only while it is open (and leaving), so it starts with nobody picked and the search empty. */
export function AddMemberDialog({ group, isOpen, onClose }: { group: AdminGroup; isOpen: boolean; onClose: () => void }) {
  const present = useUntilExited(isOpen, 240);
  return present ? <AddMemberForm group={group} isOpen={isOpen} onClose={onClose} /> : null;
}

function AddMemberForm({ group, isOpen, onClose }: { group: AdminGroup; isOpen: boolean; onClose: () => void }) {
  const t = useText();
  const { client, dir, access } = useAdmin();
  const refresh = useRefreshDirectory();
  const fail = useFail();
  const [picked, setPicked] = useState('');
  const [admin, setAdmin] = useState(false);
  const [query, setQuery] = useState('');

  const inGroup = new Set((dir.groupMembers[group.id] ?? []).map((member) => member.user_id));
  const people = dir.members.filter((member) => member.status === 'active' && !inGroup.has(member.user_id));
  const needle = query.trim().toLocaleLowerCase();
  const matches = (person: Pick<OrgMember, 'full_name' | 'username' | 'email' | 'user_id'>) =>
    !needle || `${personName(person)} ${person.email ?? ''}`.toLocaleLowerCase().includes(needle);
  const shown = people.filter(matches);
  // Pending invitations can't be put in a group before the person signs in; their groups are set in the invitation.
  const invited = access.orgAdmin ? dir.invitations.filter((item) => !needle || item.email.toLocaleLowerCase().includes(needle)) : [];
  const chosen = people.find((person) => person.user_id === picked);
  // The list takes the room its people need, up to a screenful, so a short result does not leave a blank dialog.
  const listHeight = Math.min(280, Math.max(112, (shown.length + invited.length) * 58));

  const add = useMutation({
    mutationFn: () => client.addGroupMember(group.id, picked, admin ? 'GROUP_ADMIN' : 'MEMBER'),
    onSuccess: async () => {
      await refresh();
      toast({ tone: 'success', title: t('ad.add.done', { name: chosen ? personName(chosen) : '', group: group.name }) });
      onClose();
    },
    onError: (failure) => { fail(failure, t('ad.add.failed')); if (status(failure) === 403) onClose(); },
  });

  const submit = () => { if (chosen && !add.isPending) add.mutate(); };

  return (
    <Dialog isOpen={isOpen} onOpenChange={(next) => { if (!next && !add.isPending) onClose(); }} purpose="form" width={504}>
      <Layout
        header={<DialogHeader title={t('ad.add.title', { name: group.name })} onOpenChange={(next) => { if (!next && !add.isPending) onClose(); }} />}
        content={(
          <LayoutContent>
            <VStack gap={4}>
              {people.length > 7 && (
                <TextInput type="search" label={t('ad.add.search')} isLabelHidden placeholder={t('ad.add.search')} startIcon={<Icon icon={Search} />}
                  hasClear value={query} onChange={setQuery} />
              )}
              <ScrollableArea label={t('ad.add.person')} height={listHeight}>
                {shown.length + invited.length === 0 ? (
                  <Text color="secondary" role="status">{people.length ? t('ad.add.noMatch') : t('ad.add.nobody')}</Text>
                ) : (
                  <RadioList label={t('ad.add.person')} isLabelHidden value={picked} onChange={setPicked}>
                    {shown.map((person) => (
                      <RadioListItem key={person.user_id} value={person.user_id} label={personName(person)} description={person.email ?? undefined}
                        startContent={<Avatar name={personName(person)} size="sm" tooltip={false} aria-hidden="true" />} />
                    ))}
                    {invited.map((item) => (
                      <RadioListItem key={`invited:${item.id}`} value={`invited:${item.id}`} isDisabled label={item.email} description={t('ad.add.invited')}
                        startContent={<Icon icon={Mail} color="secondary" />} />
                    ))}
                  </RadioList>
                )}
              </ScrollableArea>
              <Switch label={t('ad.add.admin')} value={admin} onChange={setAdmin} description={t('ad.add.adminText', { name: group.name })} />
            </VStack>
          </LayoutContent>
        )}
        footer={(
          <FormFooter pending={add.isPending} onCancel={onClose}>
            <Button label={chosen ? t('ad.add.submitName', { name: personName(chosen) }) : t('ad.add.submit')} variant="primary"
              isLoading={add.isPending} isDisabled={!chosen} onClick={submit} />
          </FormFooter>
        )}
      />
    </Dialog>
  );
}
