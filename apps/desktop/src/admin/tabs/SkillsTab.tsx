import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { Section } from '@astryxdesign/core/Section';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { pixel } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileArchive, Plus, Sparkles, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, storageRequest } from '../../platform/client';
import type { Scope, Skill } from '../../platform/workspace';
import { useUntilExited } from '../../shell/exit';
import { useShell } from '../../shell/store';
import { toast } from '../../shell/toast';
import { formatBytes, useText } from '../../workspace/text';
import { useAdmin, useAttempt, useFail } from '../context';
import { groupRows } from '../model';
import { inPlace, type Place } from '../data';
import { DataTable, fill } from '../DataTable';
import { Confirm, Filter, Intro, RowAction, useTarget } from '../parts';
import { Loaded, VisibilityToggle, usePlaceName, useSharedWith } from './frame';

type View = 'all' | 'visible' | 'hidden';

/** Skills shared with the organization or a group (AdminSkills). */
export function SkillsTab({ place }: { place: Place }) {
  const t = useText();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { client, shared } = useAdmin();
  const attempt = useAttempt();
  const fail = useFail();
  const sharedWith = useSharedWith();
  const name = usePlaceName(place);
  const [view, setView] = useState<View>('all');
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [archive, setArchive] = useState<File>();
  const picker = useRef<HTMLInputElement>(null);
  const removal = useTarget<Skill>();
  const items = inPlace(shared.skills.data, place);
  const hiddenCount = items.filter((item) => item.hidden_from_members).length;
  const rows = items.filter((item) => view === 'all' || (view === 'hidden') === Boolean(item.hidden_from_members));

  // Ctrl+N starts a new skill in the Skills screen.
  useEffect(() => {
    useShell.getState().setNewItem(() => navigate('/skills/new'));
    return () => useShell.getState().setNewItem(undefined);
  }, [navigate]);

  const refresh = () => cache.invalidateQueries({ queryKey: ['workspace-skills'] });

  async function setHidden(skill: Skill, hidden: boolean, undo = true) {
    setBusy((now) => new Set(now).add(skill.id));
    try {
      await client.saveSkill(skill.id, { display_name: skill.display_name, hidden_from_members: hidden });
      await refresh();
      toast({
        tone: 'success', title: t(hidden ? 'ad.skills.nowHidden' : 'ad.skills.nowVisible', { name: skill.display_name }),
        action: undo ? { label: t('ad.undo'), onPress: () => void setHidden(skill, !hidden, false) } : undefined,
      });
    } catch (error) {
      fail(error, t('ad.skills.failed'));
    } finally {
      setBusy((now) => { const next = new Set(now); next.delete(skill.id); return next; });
    }
  }

  return (
    <>
      <VStack gap={6}>
        <Intro text={t(place.kind === 'org' ? 'ad.skills.introOrg' : 'ad.skills.introGroup', { name })}>
          <Button label={t('ad.skills.zip')} variant="secondary" icon={<Icon icon={Upload} />} onClick={() => picker.current?.click()} />
          <Button label={t('ad.skills.new')} variant="primary" icon={<Icon icon={Plus} />} endContent={<Kbd keys="mod+n" />} href="/skills/new" />
        </Intro>
        {/* The picker is the hidden input the "Upload .zip" button presses. */}
        <input ref={picker} type="file" hidden accept=".zip,application/zip" aria-label={t('ad.skills.zip')}
          onChange={(event) => {
            const file = event.target.files?.item(0);
            event.target.value = '';
            if (file) setArchive(file);
          }} />
        {items.length > 0 && (
          <Filter<View> label={t('ad.filter.status')} value={view} onChange={setView} items={[
            { id: 'all', label: t('ad.filter.all'), count: items.length },
            { id: 'visible', label: t('ad.filter.visible'), count: items.length - hiddenCount },
            { id: 'hidden', label: t('ad.filter.hidden'), count: hiddenCount },
          ]} />
        )}
        <Loaded query={shared.skills}>
          <DataTable label={t('ad.skills.table')} rows={rows} rowKey={(skill) => skill.id}
            empty={<EmptyState headingLevel={3} isCompact icon={<Icon icon={Sparkles} size="lg" />} title={t(items.length ? 'ad.skills.noMatch' : 'ad.skills.none')} />}
            columns={[
              {
                id: 'skill', label: t('ad.col.skill'), width: fill(120),
                cell: (skill) => <Link href={`/skills/${encodeURIComponent(skill.id)}`} color="primary" weight="medium">{skill.display_name}</Link>,
              },
              { id: 'command', label: t('ad.col.command'), width: fill(96), cell: (skill) => <Text type="code" color="secondary">/{skill.name}</Text> },
              { id: 'shared', label: t('ad.col.sharedWith'), width: fill(104), cell: (skill) => <Text color="secondary">{sharedWith(skill)}</Text> },
              { id: 'source', label: t('ad.col.source'), width: pixel(80), cell: (skill) => <Text color="secondary">{skill.source_type.toUpperCase()}</Text> },
              {
                id: 'hidden', label: t('ad.col.hiddenShort'), width: pixel(128),
                cell: (skill) => (
                  <VisibilityToggle hidden={Boolean(skill.hidden_from_members)} name={skill.display_name} busy={busy.has(skill.id)}
                    onToggle={() => void setHidden(skill, !skill.hidden_from_members)} />
                ),
              },
              {
                id: 'actions', srLabel: t('ad.col.actions'), width: pixel(120), align: 'end',
                cell: (skill) => <RowAction name={t('ad.row.delete', { name: skill.display_name })} onClick={() => removal.show(skill)}>{t('ad.delete')}</RowAction>,
              },
            ]} />
        </Loaded>
      </VStack>

      <ZipDialog file={archive} place={place} onClose={() => setArchive(undefined)} onDone={refresh} />

      <Confirm isOpen={removal.open} onClose={removal.hide}
        title={t('ad.delete.title', { name: removal.target?.display_name ?? '' })} description={t('ad.skills.deleteText')}
        confirmLabel={t('ad.skills.deleteConfirm')} error={t('ad.delete.failed')}
        onConfirm={() => attempt(async () => {
          if (!removal.target) return;
          await client.deleteSkill(removal.target.id);
          await refresh();
          toast({ tone: 'success', title: t('ad.delete.done', { name: removal.target.display_name }) });
        }, t('ad.delete.failed'))} />
    </>
  );
}

/** A skill package (.zip) chosen from the toolbar: name it, say who gets it, and send it. */
function ZipDialog({ file, place, onClose, onDone }: { file?: File; place: Place; onClose: () => void; onDone: () => Promise<unknown> }) {
  // The form keeps what it was about while the dialog leaves.
  const last = useRef(file);
  if (file) last.current = file;
  const present = useUntilExited(Boolean(file), 240);
  const shown = file ?? last.current;
  if (!present || !shown) return null;
  return <ZipForm key={`${shown.name}:${shown.size}:${shown.lastModified}`} file={shown} isOpen={Boolean(file)} place={place} onClose={onClose} onDone={onDone} />;
}

function ZipForm({ file, isOpen, place, onClose, onDone }: { file: File; isOpen: boolean; place: Place; onClose: () => void; onDone: () => Promise<unknown> }) {
  const t = useText();
  const { client, dir } = useAdmin();
  const fail = useFail();
  const [name, setName] = useState(file.name.replace(/\.zip$/i, ''));
  const [target, setTarget] = useState<string>(place.kind === 'group' ? place.id : 'ORG');
  const [shown, setShown] = useState(false);
  const label = name.trim();
  const valid = Boolean(label) && file.name.toLowerCase().endsWith('.zip') && file.size > 0;

  // Where it can go: the organization (organization admins) or any group Admin shows. A group's page offers only that group.
  const options = [
    ...(place.kind === 'org' ? [{ value: 'ORG', label: t('ad.scope.org', { name: dir.org?.name ?? t('ad.org') }) }] : []),
    ...groupRows(place.kind === 'org' ? dir.groups : dir.groups.filter((group) => group.id === place.id))
      .map(({ group }) => ({ value: group.id, label: t('ad.scope.group', { name: group.name }) })),
  ];

  const send = useMutation({
    mutationFn: async () => {
      const reservation = await client.reserveSkill();
      const response = await storageRequest(reservation.upload_url, { method: 'PUT', body: file });
      await response.body?.cancel();
      const scope: Scope = target === 'ORG' ? { visibility: 'ORG' } : { visibility: 'GROUP', group_id: target };
      return client.confirmSkill(reservation.upload_id, label, scope);
    },
    onSuccess: async (skill) => {
      await onDone();
      toast({ tone: 'success', title: t('ad.zip.done', { name: skill.display_name }) });
      onClose();
    },
    // A refusal because the role changed closes the dialog and syncs the session; anything else is said inside the dialog.
    onError: (error) => { if (error instanceof ApiError && error.status === 403) { fail(error, t('ad.zip.failed')); onClose(); } },
  });

  const submit = () => {
    setShown(true);
    if (valid && !send.isPending) send.mutate();
  };
  const close = (next: boolean) => { if (!next && !send.isPending) onClose(); };

  return (
    <Dialog isOpen={isOpen} onOpenChange={close} purpose="form" width={464}>
      <Layout
        header={<DialogHeader title={t('ad.zip.title')} subtitle={t('ad.zip.text')} onOpenChange={close} />}
        content={(
          <LayoutContent>
            <VStack gap={4}>
              <Section variant="muted" padding={2}>
                <HStack gap={2} vAlign="center">
                  <Icon icon={FileArchive} color="secondary" />
                  <StackItem size="fill"><Text weight="medium" maxLines={1}>{file.name}</Text></StackItem>
                  <Text type="supporting" color="secondary">{formatBytes(file.size)}</Text>
                  <IconButton label={t('ad.zip.remove')} icon={<Icon icon={X} />} variant="ghost" size="sm" isDisabled={send.isPending} onClick={onClose} />
                </HStack>
              </Section>
              <TextInput label={t('ad.zip.name')} hasAutoFocus autoComplete="off" value={name} onChange={setName} onEnter={submit}
                status={shown && !label ? { type: 'error', message: t('ad.zip.nameRequired') } : undefined} />
              <Selector label={t('ad.zip.share')} value={target} onChange={setTarget} options={options} isDisabled={options.length < 2} />
              {send.isError && (
                <VStack role="alert"><Banner status="error" title={t('ad.zip.failed')} /></VStack>
              )}
            </VStack>
          </LayoutContent>
        )}
        footer={(
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={t('cancel')} variant="secondary" isDisabled={send.isPending} onClick={onClose} />
              <Button label={t('ad.zip.submit')} variant="primary" isLoading={send.isPending} onClick={submit} />
            </HStack>
          </LayoutFooter>
        )}
      />
    </Dialog>
  );
}
