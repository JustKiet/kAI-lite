import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Code } from '@astryxdesign/core/Code';
import { Icon } from '@astryxdesign/core/Icon';
import { Link } from '@astryxdesign/core/Link';
import { LayoutContent, Layout } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Table, proportional, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plug, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Client } from '../platform/client';
import { PageHeader, ListDetail } from '../shell/Page';
import { useShell } from '../shell/store';
import { toast } from '../shell/toast';
import { ConnectorDialog } from './ConnectorDialog';
import { useConnectFlow } from './connect';
import { connectorIcon, type ConnectorInfo } from './kit';
import { DetailFailed, DetailMessage, DetailSkeleton, ListPane, type NavRow } from './layout';
import { Block, ConnectionLabel, Facts, NewButton, ScopeLabel, useScopes } from './parts';
import { DeleteDialog, type WorkspaceProps } from './shared';
import { useDate, useText, useWhen } from './text';
import { useAgentUsage } from './usage';

type Props = WorkspaceProps & { client: Client };
const key = ['workspace-connectors'];
const PREVIEW_TOOLS = 6;

export function Connectors({ client, identity }: Props) {
  const t = useText();
  const navigate = useNavigate();
  const { id } = useParams();
  const create = id === 'new';
  const list = useQuery({ queryKey: key, queryFn: client.connectors });
  const rows = (list.data ?? []) as ConnectorInfo[];
  const flow = useConnectFlow(client);
  const [editing, setEditing] = useState<ConnectorInfo>();

  useEffect(() => {
    useShell.getState().setNewItem(() => navigate('/connectors/new'));
    return () => useShell.getState().setNewItem(undefined);
  }, [navigate]);

  const row = (connector: ConnectorInfo): NavRow => ({
    id: connector.id, to: `/connectors/${encodeURIComponent(connector.id)}`, icon: connectorIcon(connector), title: connector.name,
    detail: connector.is_builtin ? undefined : connector.slug,
    trailing: connector.is_builtin ? <Text type="supporting">{t('ws.cx.public')}</Text> : <ConnectionLabel connector={connector} quiet />,
  });
  const servers = rows.filter((connector) => !connector.is_builtin);
  const builtin = rows.filter((connector) => connector.is_builtin);
  const sections = [
    ...(servers.length ? [{ id: 'servers', label: t('ws.cx.yours'), rows: servers.map(row) }] : []),
    ...(builtin.length ? [{ id: 'builtin', label: t('ws.conn.builtInGroup'), rows: builtin.map(row) }] : []),
  ];

  let pane;
  if (!id || create) {
    pane = (
      <DetailMessage header={<PageHeader title={t('workspaceConnectors')} />} icon={Plug} title={t('ws.cx.selectTitle')}>
        {t('selectConnector')}
      </DetailMessage>
    );
  } else {
    pane = (
      <ConnectorPane key={id} client={client} identity={identity} id={id} name={rows.find((item) => item.id === id)?.name ?? ''}
        flow={flow} onEdit={setEditing} />
    );
  }

  return (
    <>
      <ListDetail
        listLabel={t('workspaceConnectors')}
        saveId="connectors"
        list={(
          <ListPane
            title={t('workspaceConnectors')}
            count={rows.length}
            sections={sections}
            selected={create ? undefined : id}
            pending={list.isPending}
            failed={list.isError}
            retry={() => void list.refetch()}
            empty={{ icon: Plug, title: t('ws.cx.emptyTitle'), text: t('ws.cx.emptyText') }}
            actions={(
              <NewButton label={t('newConnector')} href="/connectors/new" />
            )}
          />
        )}
      >
        {pane}
      </ListDetail>
      {flow.dialogs}
      <ConnectorDialog client={client} identity={identity} isOpen={create} onClose={() => navigate('/connectors')}
        onSaved={(saved) => {
          navigate(`/connectors/${saved.id}`, { replace: true });
          if (saved.auth_type !== 'none') flow.connect(saved);
        }} />
      <ConnectorDialog client={client} identity={identity} item={editing} isOpen={Boolean(editing)} onClose={() => setEditing(undefined)}
        onSaved={() => setEditing(undefined)} />
    </>
  );
}

function ConnectorPane({ client, identity, id, name, flow, onEdit }: {
  client: Client; identity: WorkspaceProps['identity']; id: string; name: string;
  flow: ReturnType<typeof useConnectFlow>; onEdit: (connector: ConnectorInfo) => void;
}) {
  const t = useText();
  const detail = useQuery({ queryKey: [...key, id], queryFn: () => client.connector(id) });
  const header = (title: string) => <PageHeader crumbs={[{ label: t('workspaceConnectors'), to: '/connectors' }]} title={title} />;
  if (detail.isError) return <DetailFailed header={header(name || t('workspaceConnectors'))} retry={() => void detail.refetch()} />;
  if (!detail.data) return <DetailSkeleton header={header(name || t('loading'))} label={t('loading')} />;
  return <ConnectorDetail client={client} identity={identity} item={detail.data as ConnectorInfo} flow={flow} onEdit={onEdit} />;
}

type ToolRow = { name: string; description: string };

function ConnectorDetail({ client, identity, item, flow, onEdit }: {
  client: Client; identity: WorkspaceProps['identity']; item: ConnectorInfo; flow: ReturnType<typeof useConnectFlow>;
  onEdit: (connector: ConnectorInfo) => void;
}) {
  const t = useText();
  const date = useDate();
  const when = useWhen();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const scopes = useScopes(identity);
  const usage = useAgentUsage(client, 'connector', item.id);
  const [all, setAll] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const refresh = () => { void cache.invalidateQueries({ queryKey: key }); void cache.invalidateQueries({ queryKey: ['workspace-agents'] }); };

  const test = useMutation({
    mutationFn: () => client.testConnector(item.id),
    onSuccess: (probe) => {
      refresh();
      const ok = probe.status === 'ok';
      toast({
        tone: ok ? 'success' : 'danger', title: ok ? t('ws.cx.testOk') : t('ws.cx.testFailed'),
        description: ok ? t('ws.connect.tools', { count: probe.tools?.length ?? 0 }) : probe.error ?? probe.status.replaceAll('_', ' '),
      });
    },
    onError: () => toast({ tone: 'danger', title: t('connectorTestFailed') }),
  });
  const disconnect = useMutation({
    mutationFn: () => client.deleteCredential(item.id),
    onSuccess: refresh,
  });

  const manage = item.can_manage;
  const connectable = item.auth_type !== 'none' && !item.is_builtin;
  const tools = item.tools ?? [];
  const shown = all ? tools : tools.slice(0, PREVIEW_TOOLS);
  const checked = when.ago(item.last_checked_at);
  const checkedLong = when.ago(item.last_checked_at, 'long');
  const fetched = when.ago(item.tools_fetched_at, 'long');
  const rejected = item.auth_status === 'expired' || item.auth_status === 'error';
  const detail = item.last_error ? t(checkedLong ? 'ws.cx.attempt' : 'ws.cx.attemptUndated', { when: checkedLong ?? '', error: item.last_error }) : '';
  const owner = item.owner_user_id && item.owner_user_id === identity.profile.id ? t('ws.you') : undefined;
  const added = date(item.created_at);
  const used = usage.agents?.map((agent) => agent.name).join(', ');

  const columns = useMemo<TableColumn<ToolRow>[]>(() => [
    { key: 'name', header: t('name'), width: proportional(2, { minWidth: 160 }), renderCell: (tool) => <Code>{tool.name}</Code> },
    {
      key: 'description', header: t('description'), width: proportional(3, { minWidth: 200 }),
      renderCell: (tool) => <Text color="secondary">{tool.description}</Text>,
    },
  ], [t]);

  const credential = !connectable ? undefined : item.has_credential
    ? (
      <HStack gap={2} vAlign="center">
        <Text>
          {item.secret_hint && <Code>••••{item.secret_hint}</Code>}
          {item.secret_hint ? ' · ' : ''}{t(item.auth_status === 'expired' ? 'ws.cx.rejected' : item.auth_status === 'error' ? 'ws.cx.saved' : 'ws.conn.connected').toLowerCase()}
        </Text>
        <Button label={t('disconnectConnector')} variant="ghost" size="sm" isLoading={disconnect.isPending} onClick={() => disconnect.mutate()} />
      </HStack>
    ) : t('ws.conn.notConnected');

  const facts = [
    ...(item.is_builtin ? [] : [{ label: t('connectorUrl'), value: item.url, mono: true }]),
    { label: t('ws.cx.id'), value: item.slug, mono: true },
    { label: t('connectorAuth'), value: t(item.auth_type === 'oauth2' ? 'ws.cx.authOauthLong' : item.auth_type === 'header' ? 'ws.cx.authHeaderLong' : 'ws.cx.authNoneLong') },
    ...(credential ? [{ label: t('ws.cx.credential'), value: credential }] : []),
    ...(checked ? [{ label: t('ws.cx.lastChecked'), value: when.at(item.last_checked_at) }] : []),
    ...(added ? [{ label: t(owner ? 'ws.cx.addedBy' : 'ws.cx.addedOn'), value: owner ? `${owner} · ${added}` : added }] : []),
    {
      label: t('ws.usedBy'),
      value: usage.pending ? '…' : usage.failed ? t('ws.usedByFailed') : used || t('ws.usedByNone'),
    },
  ];

  return (
    <Layout
      height="fill"
      header={(
        <PageHeader crumbs={[{ label: t('workspaceConnectors'), to: '/connectors' }]} title={item.name}
          extra={(
            <HStack gap={3} vAlign="center">
              <ConnectionLabel connector={item} quiet />
              <ScopeLabel scopes={scopes} scope={item} />
            </HStack>
          )}>
          <Button label={t('ws.cx.test')} variant="secondary" size="sm" isLoading={test.isPending} onClick={() => test.mutate()} />
          {connectable && (
            <Button label={t(item.has_credential ? 'ws.cx.reconnect' : 'ws.cx.connect')}
              variant={item.has_credential && !rejected ? 'secondary' : 'primary'} size="sm"
              icon={<Icon icon={item.has_credential ? RefreshCw : Plug} />} isLoading={flow.waiting} isInterruptible
              onClick={() => (flow.waiting ? flow.show() : flow.connect(item))} />
          )}
          {manage && (
            <MoreMenu label={t('ws.more')} alignment="end"
              items={[
                { label: t('ws.edit'), icon: Pencil, onClick: () => onEdit(item) },
                { type: 'divider' },
                { label: t('deleteConnector'), icon: Trash2, variant: 'destructive', onClick: () => setConfirming(true) },
              ]} />
          )}
        </PageHeader>
      )}
      content={(
        <LayoutContent padding={6}>
          <VStack gap={6} maxWidth={760}>
            {item.description && <Text>{item.description}</Text>}
            {rejected && (
              <Banner status={item.auth_status === 'expired' ? 'warning' : 'error'}
                title={t(item.auth_status === 'expired' ? 'ws.cx.rejectedTitle' : 'ws.cx.errorTitle')}
                description={`${t(item.auth_status === 'expired' ? 'ws.cx.rejectedText' : 'ws.cx.errorText')}${detail && ` ${detail}`}`}
                endContent={connectable && item.auth_status === 'expired'
                  ? <Button label={t('ws.cx.reconnect')} size="sm" variant="secondary" onClick={() => flow.connect(item)} />
                  : <Button label={t('ws.cx.test')} size="sm" variant="secondary" isLoading={test.isPending} onClick={() => test.mutate()} />} />
            )}
            {disconnect.isError && <Banner status="error" title={t('updateFailed')} role="alert" />}

            <Facts rows={facts} label={item.name} />

            <Block title={t('connectorTools')} description={tools.length
              ? t(fetched ? 'ws.cx.toolsFetched' : 'ws.cx.toolsText', { count: tools.length, when: fetched ?? '' })
              : undefined}>
              {tools.length === 0 && <Text color="secondary">{t('noConnectorTools')}</Text>}
              {tools.length > 0 && (
                <Table<ToolRow>
                  aria-label={t('connectorTools')}
                  data={shown.map((tool) => ({ name: tool.name, description: tool.description ?? '' }))}
                  columns={columns}
                  idKey="name"
                  density="compact"
                />
              )}
              {tools.length > PREVIEW_TOOLS && (
                <HStack>
                  <Link aria-expanded={all} onClick={() => setAll(!all)}>{t(all ? 'ws.cx.showFewer' : 'ws.cx.showAll', { count: tools.length })}</Link>
                </HStack>
              )}
            </Block>
          </VStack>
          <DeleteDialog isOpen={confirming} onClose={() => setConfirming(false)} label={t('deleteConnector')} name={item.name}
            body={t('ws.delete.connector')}
            remove={async () => {
              await client.deleteConnector(item.id);
              refresh();
              navigate('/connectors', { replace: true });
            }} />
        </LayoutContent>
      )}
    />
  );
}
