import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { useHotkeys, useMediaQuery } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent, LayoutPanel } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Copy, EyeOff, MessageSquare, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Client } from '../platform/client';
import type { AgentConnector, AgentRecord, Scope, Skill } from '../platform/workspace';
import { PageHeader, ListDetail } from '../shell/Page';
import { useShell } from '../shell/store';
import { toast } from '../shell/toast';
import { AgentReadOnly } from './AgentReadOnly';
import {
  ConnectorsBlock, IdentityBlock, InstructionsBlock, ModelBlock, SectionOutline, SharingBlock, SkillsBlock, maxTokensProblem,
} from './AgentBlocks';
import { countChanges, draftFrom, planAttachments, toolsOf, type Draft } from './agent-draft';
import { useConnectFlow } from './connect';
import { type Attached, type ConnectorInfo, type ModelInfo, modelName, needsAccount } from './kit';
import { DetailFailed, DetailMessage, DetailSkeleton, ListPane, groupByScope } from './layout';
import { Marker, NewButton, StatusLabel } from './parts';
import { DeleteDialog, dialogOpen, personalScope, type WorkspaceProps } from './shared';
import { useText } from './text';

type Props = WorkspaceProps & { client: Client };
const key = ['workspace-agents'];

export function Agents({ client, identity }: Props) {
  const t = useText();
  const navigate = useNavigate();
  const { id } = useParams();
  const isNew = id === 'new';
  const visible = useQuery({ queryKey: [...key, 'visible'], queryFn: () => client.workspaceAgents() });
  const managed = useQuery({ queryKey: [...key, 'managed'], queryFn: () => client.workspaceAgents(true) });
  const models = useQuery({ queryKey: ['chat-models'], queryFn: client.models });
  const catalog = (models.data ?? []) as ModelInfo[];
  const rows = [...new Map([...(visible.data ?? []), ...(managed.data ?? [])].map((item) => [item.id, item])).values()];

  useEffect(() => {
    useShell.getState().setNewItem(() => navigate('/agents/new'));
    return () => useShell.getState().setNewItem(undefined);
  }, [navigate]);

  const sections = groupByScope(t, identity, rows, (item) => {
    const model = catalog.find((entry) => entry.id === item.model_name);
    return {
      id: item.id, to: `/agents/${encodeURIComponent(item.id)}`, icon: Bot, title: item.name,
      detail: model ? modelName(model) : item.model_name,
      trailing: item.hidden_from_members ? <Marker icon={EyeOff} label={t('ws.hidden')} /> : undefined,
    };
  });

  let pane;
  if (!id) {
    pane = <DetailMessage header={<PageHeader title={t('workspaceAgents')} />} icon={Bot} title={t('ws.agents.selectTitle')}>{t('selectAgent')}</DetailMessage>;
  } else if (isNew) {
    pane = (
      <AgentEditor key="new" client={client} identity={identity} skills={[]} links={[]} models={catalog}
        modelsFailed={models.isError} retryModels={() => void models.refetch()} attachmentsFailed={false}
        retryAttachments={() => undefined} reload={() => undefined} />
    );
  } else {
    pane = (
      <AgentPane key={id} client={client} identity={identity} id={id} managed={managed} models={catalog}
        modelsFailed={models.isError} retryModels={() => void models.refetch()}
        name={rows.find((item) => item.id === id)?.name ?? ''} />
    );
  }

  return (
    <ListDetail
      listLabel={t('workspaceAgents')}
      saveId="agents"
      list={(
        <ListPane
          title={t('workspaceAgents')}
          count={rows.length}
          sections={sections}
          selected={isNew ? undefined : id}
          pending={visible.isPending}
          failed={visible.isError}
          retry={() => void visible.refetch()}
          empty={{ icon: Bot, title: t('ws.agents.emptyTitle'), text: t('ws.agents.emptyText') }}
          actions={(
            <NewButton label={t('newAgent')} href="/agents/new" />
          )}
        />
      )}
    >
      {pane}
    </ListDetail>
  );
}

/** Loads one agent with its skills and connectors, then shows the editor or the read-only summary. */
function AgentPane({ client, identity, id, managed, models, modelsFailed, retryModels, name }: {
  client: Client; identity: WorkspaceProps['identity']; id: string; managed: { isPending: boolean; data?: AgentRecord[] };
  models: ModelInfo[]; modelsFailed: boolean; retryModels: () => void; name: string;
}) {
  const t = useText();
  const cache = useQueryClient();
  const [version, setVersion] = useState(0);
  const detail = useQuery({ queryKey: [...key, 'detail', id], queryFn: () => client.agentDetail(id) });
  const skills = useQuery({ queryKey: [...key, id, 'skills'], queryFn: () => client.agentSkills(id) });
  const connectors = useQuery({ queryKey: [...key, id, 'connectors'], queryFn: () => client.agentConnectors(id) });
  const flow = useConnectFlow(client);
  const attachmentsFailed = skills.isError || connectors.isError;
  const editable = Boolean(managed.data?.some((item) => item.id === id));
  const header = (title: string) => <PageHeader crumbs={[{ label: t('workspaceAgents'), to: '/agents' }]} title={title} />;

  const reload = useCallback(() => {
    void cache.invalidateQueries({ queryKey: [...key, id] }).then(() => setVersion((current) => current + 1));
  }, [cache, id]);

  if (detail.isError) return <DetailFailed header={header(name || t('workspaceAgents'))} retry={() => void detail.refetch()} />;
  if (!detail.data || managed.isPending || skills.isPending || connectors.isPending) {
    return <DetailSkeleton header={header(name || t('loading'))} label={t('loading')} />;
  }
  const attached = (connectors.data ?? []) as Attached[];
  if (!editable) {
    return (
      <>
        <AgentReadOnly client={client} identity={identity} item={detail.data} skills={skills.data ?? []} links={attached} models={models}
          attachmentsFailed={attachmentsFailed} onConnect={flow.connect} />
        {flow.dialogs}
      </>
    );
  }
  return (
    <AgentEditor key={`${id}:${version}`} client={client} identity={identity} item={detail.data} skills={skills.data ?? []} links={attached}
      models={models} modelsFailed={modelsFailed} retryModels={retryModels} attachmentsFailed={attachmentsFailed}
      retryAttachments={() => { void skills.refetch(); void connectors.refetch(); }} reload={reload} />
  );
}

function AgentEditor({ client, identity, item, skills, links, models, modelsFailed, retryModels, attachmentsFailed, retryAttachments, reload }: {
  client: Client; identity: WorkspaceProps['identity']; item?: AgentRecord; skills: Skill[]; links: AgentConnector[];
  models: ModelInfo[]; modelsFailed: boolean; retryModels: () => void; attachmentsFailed: boolean; retryAttachments: () => void;
  reload: () => void;
}) {
  const t = useText();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const scroller = useRef<HTMLDivElement>(null);
  const wide = useMediaQuery('(min-width: 1400px)', true);
  const [scope, setScope] = useState<Scope>(item ?? personalScope);
  const [base, setBase] = useState(() => draftFrom(item, skills, links));
  const [draft, setDraft] = useState<Draft>(base);
  // Connectors open at first when there is something to look at: a narrowed tool list, or an account to connect.
  const [open, setOpen] = useState(() => new Set([
    ...base.connectors.filter((entry) => entry.mode !== 'all').map((entry) => entry.id),
    ...links.filter((link) => needsAccount(link.connector as ConnectorInfo)).map((link) => link.connector.id),
  ]));
  const [confirming, setConfirming] = useState(false);
  const flow = useConnectFlow(client);
  const patch = useCallback((change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change })), []);

  const skillCatalog = useQuery({ queryKey: ['workspace-skills', 'visible'], queryFn: () => client.skills() });
  const connectorCatalog = useQuery({ queryKey: ['workspace-connectors'], queryFn: client.connectors });
  const knownSkills = useMemo(() => new Map<string, Skill>([...skills, ...(skillCatalog.data ?? [])].map((skill) => [skill.id, skill])), [skills, skillCatalog.data]);
  const knownConnectors = useMemo(() => new Map<string, ConnectorInfo>([
    ...links.map((link) => link.connector as ConnectorInfo), ...((connectorCatalog.data ?? []) as ConnectorInfo[]),
  ].map((connector) => [connector.id, connector])), [links, connectorCatalog.data]);

  const info = models.find((model) => model.id === draft.model);
  const problem = maxTokensProblem(draft.maxTokens, base.maxTokens, info);
  const changes = countChanges(draft, base, !attachmentsFailed);
  const ready = Boolean(draft.name.trim() && draft.model.trim() && !problem);

  /** Refreshes every list that shows agents; resolves once the lists have reloaded. */
  function refresh() {
    return Promise.all([
      cache.invalidateQueries({ queryKey: key }),
      cache.invalidateQueries({ queryKey: ['chat-agents'] }),
      cache.invalidateQueries({ queryKey: ['workspace-usage'] }),
    ]);
  }

  const save = useMutation({
    mutationFn: async () => {
      const efforts = info?.supports_reasoning_effort ? info.reasoning_effort_levels : [];
      const fieldsChanged = !item || countChanges(draft, base, false) > 0;
      const saved = fieldsChanged ? await client.saveAgent(item?.id, {
        name: draft.name.trim(), description: draft.description, system_prompt: draft.prompt,
        model_name: item?.model_name === draft.model.trim() ? undefined : draft.model.trim(),
        reasoning_effort: efforts.includes(draft.effort) ? draft.effort : undefined,
        temperature: draft.temperature !== undefined && info?.supports_temperature !== false ? draft.temperature : undefined,
        max_tokens: draft.maxTokens.trim() ? Number(draft.maxTokens) : undefined,
        ...(item ? { hidden_from_members: item.visibility !== 'PERSONAL' ? draft.hidden : undefined } : scope),
      }) : item;
      let failed = 0;
      if (!attachmentsFailed) {
        const plan = planAttachments(draft, base);
        const calls = [
          ...plan.addSkills.map((skill) => () => client.setAgentSkill(saved.id, skill, true)),
          ...plan.removeSkills.map((skill) => () => client.setAgentSkill(saved.id, skill, false)),
          // `null` means "all tools". The client sends `{ enabled_tools: tools }` only for a truthy value, so an array that serializes as null does it.
          ...plan.setConnectors.map((entry) => () => client.setAgentConnector(saved.id, entry.id,
            toolsOf(entry) ?? Object.assign([] as string[], { toJSON: () => null }))),
          ...plan.removeConnectors.map((connector) => () => client.setAgentConnector(saved.id, connector)),
        ];
        failed = (await Promise.allSettled(calls.map((call) => call()))).filter((result) => result.status === 'rejected').length;
      }
      return { saved, failed };
    },
    onSuccess: async ({ saved, failed }) => {
      await refresh();
      toast(failed
        ? { tone: 'danger', title: t('attachmentsUnavailable') }
        : { tone: 'success', title: t('workspaceSaved'), description: saved.name });
      if (!item) { navigate(`/agents/${saved.id}`, { replace: true }); return; }
      if (failed) { reload(); return; }
      const next = { ...draft, name: draft.name.trim(), maxTokens: draft.maxTokens.trim() };
      setBase(next);
      setDraft(next);
    },
    onError: () => void refresh(),
  });
  const duplicate = useMutation({
    mutationFn: () => client.duplicateAgent(item!.id),
    onSuccess: async (created) => { await refresh(); navigate(`/agents/${created.id}`); },
  });

  const submit = () => { if (ready && !save.isPending && (changes > 0 || !item)) save.mutate(); };
  useHotkeys([{ keys: 'mod+s', allowInInputs: true, onPress: () => { if (!dialogOpen()) submit(); } }]);
  const discard = () => { setDraft(base); setScope(item ?? personalScope); save.reset(); };

  return (
    <Layout
      height="fill"
      header={(
        <PageHeader crumbs={[{ label: t('workspaceAgents'), to: '/agents' }]} title={item ? base.name : t('newAgent')}
          note={(
            <HStack aria-live="polite">
              {changes > 0 && <StatusLabel variant="warning" quiet label={t('ws.unsaved', { count: changes })} />}
            </HStack>
          )}>
          {changes > 0 && <Button label={t('ws.discard')} variant="ghost" size="sm" onClick={discard} />}
          {item && !item.hidden_from_members && (
            <IconButton label={t('startAgentChat')} variant="secondary" size="sm" icon={<Icon icon={MessageSquare} />}
              href={`/chat?agent=${encodeURIComponent(item.id)}`} />
          )}
          {item && (
            <MoreMenu label={t('ws.more')} alignment="end"
              items={[
                { label: t('ws.duplicate'), icon: Copy, isDisabled: duplicate.isPending, onClick: () => duplicate.mutate() },
                { type: 'divider' },
                { label: t('deleteAgent'), icon: Trash2, variant: 'destructive', onClick: () => setConfirming(true) },
              ]} />
          )}
          <Button label={t('save')} variant="primary" size="sm" isLoading={save.isPending}
            isDisabled={!ready || save.isPending || (Boolean(item) && changes === 0)} onClick={submit} />
        </PageHeader>
      )}
      end={wide ? (
        <LayoutPanel hasDivider padding={4} width={176}>
          <SectionOutline scroller={scroller} />
        </LayoutPanel>
      ) : undefined}
      content={(
        <LayoutContent ref={scroller} padding={6}>
          <VStack gap={6} maxWidth={760}>
            {(save.isError || duplicate.isError) && <Banner status="error" title={t('updateFailed')} role="alert" />}
            <IdentityBlock draft={draft} patch={patch} autoFocus={!item} submit={submit} />
            <ModelBlock draft={draft} patch={patch} base={base} models={models} modelsFailed={modelsFailed} retryModels={retryModels} submit={submit} />
            <InstructionsBlock draft={draft} patch={patch} />
            <ConnectorsBlock draft={draft} patch={patch} catalog={(connectorCatalog.data ?? []) as ConnectorInfo[]} known={knownConnectors}
              open={open} setOpen={setOpen} onConnect={flow.connect} failed={attachmentsFailed || connectorCatalog.isError}
              retry={() => { retryAttachments(); void connectorCatalog.refetch(); }} />
            <SkillsBlock draft={draft} patch={patch} catalog={skillCatalog.data ?? []} known={knownSkills}
              failed={attachmentsFailed || skillCatalog.isError} retry={() => { retryAttachments(); void skillCatalog.refetch(); }} />
            <SharingBlock draft={draft} patch={patch} item={item} identity={identity} scope={scope} setScope={setScope} editable />
          </VStack>
          {flow.dialogs}
          {item && (
            <DeleteDialog isOpen={confirming} onClose={() => setConfirming(false)} label={t('deleteAgent')} name={item.name}
              body={t('ws.delete.agent')}
              remove={async () => {
                await client.deleteAgent(item.id);
                await refresh();
                navigate('/agents', { replace: true });
              }} />
          )}
        </LayoutContent>
      )}
    />
  );
}
