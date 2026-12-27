import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { HStack } from '@astryxdesign/core/Stack';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import { useNavigate } from 'react-router';
import { conversationKey, conversationsKey, messagesKey, projectsKey, type ChatRuns } from '../chat/runs';
import type { Client, Conversation, Project } from '../platform/client';
import { toast } from './toast';
import { tempo } from './exit';

export type Management =
  | { action: 'newProject' }
  | { action: 'renameProject' | 'deleteProject'; project: Project }
  | { action: 'renameChat' | 'moveChat' | 'deleteChat'; thread: Conversation };

const keys = new WeakMap<Management, number>();
let nextKey = 0;

/**
 * A key per requested dialog. The closing dialog clears itself only after its exit animation, so callers key each
 * request and clear only their own: a dialog opened during that exit keeps its own state and stays open.
 */
export function managementKey(item: Management) {
  let key = keys.get(item);
  if (key === undefined) {
    key = ++nextKey;
    keys.set(item, key);
  }
  return key;
}

/**
 * Rename, move and delete for chats and projects. The frame mounts one at a time (AppShell.tsx).
 * `projects` is optional: a screen that already has the list (Chat) may pass it, otherwise the move dialog asks for it.
 */
export function HistoryDialogs({ client, runs, action: item, selected, projects: given, close }: {
  client: Client; runs: ChatRuns; action: Management; selected?: string; projects?: Project[]; close: () => void;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const asked = useQuery({ queryKey: projectsKey, queryFn: client.projects, enabled: item.action === 'moveChat' && !given });
  const projects = given ?? asked.data ?? [];
  const initial = 'project' in item ? item.project.name : 'thread' in item ? item.thread.title : '';
  const [name, setName] = useState(initial);
  const [project, setProject] = useState('thread' in item ? item.thread.project_id ?? '' : '');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(true);

  function refresh() {
    if (selected) void cache.invalidateQueries({ queryKey: conversationKey(selected) });
    void cache.invalidateQueries({ queryKey: projectsKey });
    void cache.invalidateQueries({ queryKey: conversationsKey });
  }

  /** The dialog leaves with its exit motion, then the frame unmounts it. */
  function dismiss() {
    setOpen(false);
    setTimeout(close, 160 * tempo);
  }

  /** Closing is refused while a change is being saved. */
  const onOpenChange = (next: boolean) => { if (!next && !pending) dismiss(); };

  async function run(change: () => Promise<unknown>) {
    setPending(true);
    setFailed(false);
    try {
      await change();
      refresh();
      dismiss();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  if (item.action === 'deleteChat' || item.action === 'deleteProject') {
    const chat = item.action === 'deleteChat';
    const target = item;
    return (
      <AlertDialog
        isOpen={open}
        onOpenChange={onOpenChange}
        title={t(chat ? 'deleteChatTitle' : 'deleteProjectTitle', { name: initial })}
        description={failed ? t('updateFailed') : t(chat ? 'deleteChatBody' : 'deleteProjectBody')}
        cancelLabel={t('cancel')}
        actionLabel={t(chat ? 'deleteChatConfirm' : 'deleteProjectConfirm')}
        isActionLoading={pending}
        onAction={() => void run(async () => {
          if ('thread' in target) {
            await (await client.deleteConversation(target.thread.id)).body?.cancel();
            runs.forget(target.thread.id);
            cache.removeQueries({ queryKey: messagesKey(target.thread.id) });
            if (selected === target.thread.id) navigate('/chat', { replace: true });
            toast({ tone: 'success', title: t('chatDeleted') });
          } else {
            await (await client.deleteProject(target.project.id)).body?.cancel();
          }
        })}
      />
    );
  }

  const moving = item.action === 'moveChat';
  const titles = { newProject: 'newProject', renameProject: 'renameProject', renameChat: 'renameChatTitle', moveChat: 'moveChat' } as const;
  const confirm = item.action === 'newProject' ? 'create' : moving ? 'move' : 'rename';
  const canSubmit = moving
    ? !pending && project !== ('thread' in item ? item.thread.project_id ?? '' : '')
    : !pending && Boolean(name.trim()) && name.trim() !== initial;

  function submit() {
    if (!canSubmit) return;
    const target = item;
    if ('thread' in target && target.action === 'moveChat') {
      void run(() => client.updateConversation(target.thread.id, { project_id: project || null }));
      return;
    }
    const value = name.trim().normalize('NFC');
    void run(() => ('project' in target ? client.updateProject(target.project.id, value)
      : 'thread' in target ? client.updateConversation(target.thread.id, { title: value })
        : client.createProject(value)));
  }

  return (
    <Dialog isOpen={open} onOpenChange={onOpenChange} purpose="form" width={440}>
      <Layout
        header={<DialogHeader title={t(titles[item.action])} onOpenChange={onOpenChange} />}
        content={(
          <LayoutContent>
            {moving && 'thread' in item ? (
              <RadioList
                label={t('project')}
                value={project}
                onChange={setProject}
                status={failed ? { type: 'error', message: t('updateFailed') } : undefined}>
                <RadioListItem value="" label={t('noProject')} />
                {projects.map((option) => (
                  <RadioListItem
                    key={option.id}
                    value={option.id}
                    label={option.name}
                    description={option.id === item.thread.project_id ? t('current') : undefined}
                  />
                ))}
              </RadioList>
            ) : (
              <TextInput
                hasAutoFocus
                label={t(item.action === 'renameChat' ? 'title' : 'name')}
                value={name}
                onChange={(value) => setName(value.slice(0, 255))}
                onEnter={submit}
                status={failed ? { type: 'error', message: t('updateFailed') } : undefined}
              />
            )}
          </LayoutContent>
        )}
        footer={(
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={t('cancel')} variant="secondary" isDisabled={pending} onClick={dismiss} />
              <Button label={t(confirm)} variant="primary" isLoading={pending} isDisabled={!canSubmit} onClick={submit} />
            </HStack>
          </LayoutFooter>
        )}
      />
    </Dialog>
  );
}
