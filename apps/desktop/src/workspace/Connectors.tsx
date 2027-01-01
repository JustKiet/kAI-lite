import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { ScrollableArea } from '@astryxdesign/core/ScrollableArea';
import { Avatar } from '@astryxdesign/core/Avatar';
import { List, ListItem } from '@astryxdesign/core/List';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Code } from '@astryxdesign/core/Code';
import { Icon } from '@astryxdesign/core/Icon';
import { Link } from '@astryxdesign/core/Link';
import { LayoutContent, Layout, LayoutFooter } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Table, proportional, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Store, Plug, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { openExternal } from '../chat/Sources';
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

function AppLogo({ slug, name, size }: { slug: string; name: string; size: 24 | 40 }) {
  // Keep image requests on the public logo service, even for installed apps from older servers.
  const src = /^[a-z0-9][a-z0-9_-]*$/i.test(slug) ? `https://logos.composio.dev/api/${slug.toLowerCase()}` : undefined;
  return <HStack aria-hidden="true"><Avatar src={src} name={name} size={size} shape="rounded" tooltip={false} /></HStack>;
}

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

  const isMarket = (c: ConnectorInfo) => c.builtin_key?.startsWith('composio:');
  const row = (connector: ConnectorInfo): NavRow => ({
    id: connector.id, to: `/connectors/${encodeURIComponent(connector.id)}`, icon: connectorIcon(connector), title: connector.name,
    leading: isMarket(connector)
      ? <AppLogo slug={connector.builtin_key!.slice('composio:'.length)} name={connector.name.split(' · ')[0]} size={24} />
      : undefined,
    detail: connector.is_builtin ? undefined : connector.slug,
    trailing: isMarket(connector) ? <ConnectionLabel connector={connector} quiet /> : connector.builtin_key === 'sheets' ? <Text type="supporting">OAuth</Text> : connector.is_builtin ? <Text type="supporting">{t('ws.cx.public')}</Text> : <ConnectionLabel connector={connector} quiet />,
  });
  const servers = rows.filter((connector) => !connector.is_builtin);
  const builtin = rows.filter((connector) => connector.is_builtin && !isMarket(connector));
  const installed = rows.filter(isMarket);
  const sections = [
    { id: 'market', rows: [{ id: 'marketplace', title: t('ws.market.title'), to: '/connectors/marketplace', icon: Store }] },
    ...(installed.length ? [{ id: 'installed', label: 'Composio', rows: installed.map(row) }] : []),
    ...(servers.length ? [{ id: 'servers', label: t('ws.cx.yours'), rows: servers.map(row) }] : []),
    ...(builtin.length ? [{ id: 'builtin', label: t('ws.conn.builtInGroup'), rows: builtin.map(row) }] : []),
  ];

  let pane;
  if (id === 'marketplace') {
    pane = <Marketplace client={client} installed={installed} />;
  } else if (!id || create) {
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
            placeholder={<ConnectorLoadingRows variant="sidebar" />}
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
  const header = (title: string) => <PageHeader title={title} />;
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

  const market = item.is_builtin && item.builtin_key?.startsWith('composio:');
  const sheets = item.is_builtin && item.builtin_key === 'sheets';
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
    { label: t('connectorAuth'), value: market && item.auth_type !== 'none' ? t('ws.market.hosted') : t(sheets || item.auth_type === 'oauth2' ? 'ws.cx.authOauthLong' : item.auth_type === 'header' ? 'ws.cx.authHeaderLong' : 'ws.cx.authNoneLong') },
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
        <PageHeader title={item.name}
          extra={(
            <HStack gap={3} vAlign="center">
              {!sheets && !market && <ConnectionLabel connector={item} quiet />}
              <ScopeLabel scopes={scopes} scope={item} />
            </HStack>
          )}>
          {!sheets && !market && <Button label={t('ws.cx.test')} variant="secondary" size="sm" isLoading={test.isPending} onClick={() => test.mutate()} />}
          {connectable && (
            <Button label={t(item.has_credential ? 'ws.cx.reconnect' : 'ws.cx.connect')}
              variant={item.has_credential && !rejected ? 'secondary' : 'primary'} size="sm"
              icon={<Icon icon={item.has_credential ? RefreshCw : Plug} />} isLoading={flow.waiting} isInterruptible
              onClick={() => (flow.waiting ? flow.show() : flow.connect(item))} />
          )}
          {market && <Button variant="ghost" size="sm" label={t('deleteConnector')} onClick={() => setConfirming(true)} />}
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
            {market && item.auth_type !== 'none' && <MarketAccount key={item.id} client={client} item={item} refresh={refresh} />}
            {sheets && <SheetsAccount key={item.id} client={client} id={item.id} refresh={refresh} />}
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
            body={t(market ? 'ws.market.delete' : 'ws.delete.connector')}
            remove={async () => {
              if (market) await client.marketAccount(item.id, 'remove');
              else await client.deleteConnector(item.id);
              refresh();
              navigate('/connectors', { replace: true });
            }} />
        </LayoutContent>
      )}
    />
  );
}


// The one-time handle belongs to this view. Never put it in URLs or query caches.
function SheetsAccount({ client, id, refresh }: { client: Client; id: string; refresh: () => void }) {
  const t = useText();
  const [handle, setHandle] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const [status, setStatus] = useState<Awaited<ReturnType<Client['sheets']>>>();
  const account = useMutation({
    retry: false,
    mutationFn: async (action: 'start' | 'status' | 'confirm' | 'confirm_composio' | 'disconnect') => {
      const proof = action === 'confirm_composio' ? status?.composio_confirmation : status?.confirmation;
      const result = await client.sheets(id, action, handle, proof);
      if (action === 'start') {
        if (!result.handle || !result.authorize_url || new URL(result.authorize_url).origin !== 'https://accounts.google.com') {
          throw new Error('Invalid authorization response');
        }
        setHandle(result.handle);
        setStatus({ phase: 'pending' });
        await openExternal(result.authorize_url);
      } else {
        setStatus(result);
        if (result.phase === 'active' || result.phase === 'disconnected') setHandle(undefined);
        if (action !== 'status') refresh();
      }
      setRemoving(false);
    },
  });
  const { mutate } = account;
  useEffect(() => { mutate('status'); }, [mutate]);
  const phase = status?.phase;
  const tone = phase === 'active' ? 'success'
    : phase === 'disconnected' || phase === 'expired' || phase === 'revoking' ? 'error' : 'warning';
  const ready = phase === 'confirm' && Boolean(status?.confirmation && handle);
  return (
    <VStack gap={3} hAlign="start">
      <Text>{t('ws.sheets.scope')}</Text>
      {status?.label && <Text>{t('ws.sheets.account', { account: status.label })}</Text>}
      {phase && (
        <HStack role="status" gap={2} vAlign="center">
          <HStack aria-hidden="true" vAlign="center" style={{ filter: `drop-shadow(0 0 var(--spacing-1) var(--color-${tone}))` }}>
            <StatusDot variant={tone} label="" />
          </HStack>
          <Text weight="bold">{t('ws.sheets.' + phase)}</Text>
        </HStack>
      )}
      {status?.via_composio && <Text>{t('ws.sheets.viaComposio')}</Text>}
      {ready && status?.composio_confirmation && !removing && (
        <Banner status="warning" title={t('ws.sheets.sharing')} />
      )}
      {account.isError && <Banner status="error" title={t('ws.sheets.failed')} />}
      {removing && <Banner status="warning" title={t('ws.sheets.revoke')} />}
      {!account.isPending && (
        <HStack gap={2}>
          {phase === 'disconnected' && <Button label={t('ws.cx.connect')} onClick={() => mutate('start')} />}
          {ready && !removing && <Button label={t('ws.sheets.approve')} onClick={() => mutate('confirm')} />}
          {ready && status?.composio_confirmation && !removing && (
            <Button label={t('ws.sheets.useComposio')} variant="secondary" onClick={() => mutate('confirm_composio')} />
          )}
          {(!status || phase === 'pending' || account.isError || phase === 'revoking') &&
            <Button label={t('ws.sheets.check')} variant="secondary" onClick={() => mutate('status')} />}
          {phase && phase !== 'disconnected' && (
            <Button label={t(removing ? 'ws.sheets.remove' : 'ws.sheets.disconnect')} variant="secondary"
              onClick={() => removing ? mutate('disconnect') : setRemoving(true)} />
          )}
          {removing && <Button label={t('cancel')} variant="ghost" onClick={() => setRemoving(false)} />}
        </HStack>
      )}
    </VStack>
  );
}

function ConnectorLoadingRows({ variant }: { variant: 'catalog' | 'sidebar' | 'tools' }) {
  const t = useText();
  const compact = variant === 'sidebar';
  const catalog = variant === 'catalog';
  const logo = compact ? '1.5rem' : '2.5rem';
  return (
    <VStack data-arrival="in-place" role="status" aria-busy="true" aria-label={t('loading')}>
      <VStack aria-hidden="true" style={{ opacity: 0.72 }}>
        <List edge={compact ? 'outset' : 'flush'} hasDividers={!compact}>
          {[28, 39, 24, 32, 42, 30].map((width, index) => (
            <ListItem key={width}
              startContent={variant !== 'tools' && <Skeleton radius={3} index={index} width={logo} height={logo} />}
              label={(
                <VStack gap={3} style={{ paddingBlock: compact ? 'var(--spacing-1)' : 'var(--spacing-3)' }}>
                  <Skeleton radius="rounded" width={`${width + (compact ? 18 : 0)}%`}
                    height={compact ? '0.75rem' : '0.875rem'} index={index + 1} />
                  {!compact && (
                    <VStack gap={2} style={{ opacity: 0.65 }}>
                      <Skeleton radius="rounded" width={index % 2 ? '84%' : '94%'} height="0.625rem" index={index + 2} />
                      <Skeleton radius="rounded" width={`${width + 20}%`} height="0.625rem" index={index + 2} />
                    </VStack>
                  )}
                </VStack>
              )}
              endContent={catalog && <Skeleton radius={3} width="5.5rem" height="var(--size-element-md)" index={index + 3} />} />
          ))}
        </List>
      </VStack>
    </VStack>
  );
}

type MarketApp = Awaited<ReturnType<Client['marketplace']>>['items'][number];

function Marketplace({ client, installed }: { client: Client; installed: ConnectorInfo[] }) {
  const t = useText();
  const [selected, setSelected] = useState<MarketApp>();
  const onOpenChange = (open: boolean) => { if (!open) setSelected(undefined); };
  const findInstalled = (app: MarketApp) => installed.find((item) => item.builtin_key === `composio:${app.slug}`);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(query.trim()); setCursor(''); }, 350);
    return () => clearTimeout(timer);
  }, [query]);
  const page = useQuery({
    placeholderData: keepPreviousData,
    queryKey: ['composio-catalog', search, cursor], queryFn: () => client.marketplace(search, cursor), retry: false,
  });
  return (
    <>
      <Layout height="fill" header={<PageHeader title={`Composio · ${t('ws.market.title')}`} />}
        content={<LayoutContent padding={6}>
          <VStack gap={5}>
            <Text>{t('ws.market.intro')}</Text>
            <TextInput label={t('ws.market.search')} value={query} onChange={setQuery} isLoading={page.isPlaceholderData} />
            {page.isPending && <ConnectorLoadingRows variant="catalog" />}
            {page.isError && <Banner status="error" title={t('ws.market.failed')}
              endContent={<Button label={t('retry')} onClick={() => void page.refetch()} />} />}
            {page.data?.items.length === 0 && <Text>{t('ws.market.empty')}</Text>}
            {page.data && page.data.items.length > 0 && (
              <VStack data-arrival="in-place" aria-busy={page.isPlaceholderData}>
                <List hasDividers edge="flush">
                  {page.data.items.map((app) => {
                    const added = findInstalled(app);
                    return (
                      <ListItem key={app.slug} itemKey={app.slug}
                        startContent={<AppLogo slug={app.slug} name={app.name} size={40} />}
                        label={(
                          <VStack gap={1} style={{ paddingBlock: 'var(--spacing-3)', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                            <HStack gap={3} vAlign="center">
                              <Text weight="bold" type="large">{app.name}</Text>
                              {added && <ConnectionLabel connector={added} quiet />}
                            </HStack>
                            {app.meta.description && <Text type="body" color="secondary">{app.meta.description}</Text>}
                          </VStack>
                        )}
                        endContent={<Button variant="secondary" label={t('ws.market.preview')} onClick={() => setSelected(app)} />} />
                    );
                  })}
                </List>
              </VStack>
            )}
            <HStack gap={2}>
              {cursor && <Button variant="ghost" isDisabled={page.isPlaceholderData} label={t('ws.market.first')} onClick={() => setCursor('')} />}
              {page.data?.next_cursor && <Button variant="secondary" isDisabled={page.isPlaceholderData} label={t('ws.market.more')} onClick={() => setCursor(page.data.next_cursor!)} />}
            </HStack>
          </VStack>
        </LayoutContent>} />
      <Dialog isOpen={Boolean(selected)} width="44rem" maxHeight="90dvh" onOpenChange={onOpenChange}>
        {selected && <MarketPreview key={selected.slug} client={client} app={selected} item={findInstalled(selected)}
          onOpenChange={onOpenChange} />}
      </Dialog>
    </>
  );
}

async function startMarketAccount(client: Client, id: string) {
  const result = await client.marketAccount(id, 'start');
  const link = new URL(result.url ?? '');
  if (link.protocol !== 'https:' || !link.hostname.endsWith('.composio.dev')) throw new Error();
  await openExternal(link.href);
}

function MarketPreview({ client, app, item, onOpenChange }: {
  client: Client; app: MarketApp; item?: ConnectorInfo; onOpenChange: (open: boolean) => void;
}) {
  const t = useText();
  const cache = useQueryClient();
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(20);
  const preview = useQuery({
    queryKey: ['composio-preview', app.slug], queryFn: () => client.previewToolkit(app.slug),
    enabled: !item, retry: false, staleTime: 60_000,
  });
  const usage = useAgentUsage(client, 'connector', item?.id);
  const refresh = () => cache.invalidateQueries({ queryKey: key });
  const install = useMutation({
    mutationFn: async () => {
      const result = await client.installToolkit(app.slug);
      if (result.auth_type === 'oauth2' && preview.data?.auth_type === 'oauth2') {
        await startMarketAccount(client, result.id);
      }
    },
    onSettled: refresh,
  });
  const data = item ?? preview.data;
  const query = filter.trim().toLowerCase();
  const tools = data?.tools.filter((tool) => ((tool.title ?? '') + ' ' + tool.name).toLowerCase().includes(query)) ?? [];
  const grants = new Map<string, string[]>();
  for (const agent of usage.agents ?? []) {
    for (const name of usage.grants?.get(agent.id) ?? []) {
      grants.set(name, [...(grants.get(name) ?? []), agent.name]);
    }
  }
  const unknown = item && (usage.failed || usage.incomplete || usage.pending);
  return (
    <Layout
      header={<DialogHeader title={app.name} onOpenChange={onOpenChange}
        startContent={<AppLogo slug={app.slug} name={app.name} size={24} />} />}
      content={(
        <LayoutContent>
          <VStack gap={3} style={{ overflowWrap: 'anywhere' }}>
            {app.meta.description && <Text color="secondary">{app.meta.description}</Text>}
            {!item && preview.isError && <Banner status="error" title={t('ws.market.previewFailed')}
              endContent={<Button label={t('retry')} onClick={() => void preview.refetch()} />} />}
            {data && (
              <>
                <HStack gap={3} vAlign="center" hAlign="between">
                  <Text weight="bold">{t('connectorTools')} · {data.tools.length}</Text>
                  {data.tools.length > 8 && <TextInput type="search" label={t('ws.market.filter')} isLabelHidden
                    placeholder={t('ws.market.filter')} hasClear value={filter}
                    onChange={(value) => { setFilter(value); setLimit(20); }} />}
                </HStack>
                {item && (usage.failed || usage.incomplete) && <Text>{t('ws.market.partial')}</Text>}
              </>
            )}
            {(data || preview.isPending) && (
              <ScrollableArea key={query} label={t('connectorTools')} role="region" overscroll="contain"
                height="clamp(10rem, 37dvh, 24rem)" paddingInlineEnd={2}>
                {!data ? <ConnectorLoadingRows variant="tools" /> : (
                  <VStack gap={2} data-arrival="in-place">
                    {!tools.length && <Text>{t('ws.market.noMatch')}</Text>}
                    {tools.length > 0 && <List hasDividers edge="flush">
                      {tools.slice(0, limit).map((tool) => {
                        const names = grants.get(tool.name);
                        return <ListItem key={tool.name} itemKey={tool.name}
                          label={<Text weight="bold">{tool.title || tool.name}</Text>}
                          description={(
                            <VStack gap={1}>
                              {tool.title && tool.title !== tool.name && <Text type="code" color="secondary">{tool.name}</Text>}
                              {tool.description && <Text>{tool.description}</Text>}
                              {names ? <Text weight="bold">{t('ws.market.enabled', { agents: names.join(', ') })}</Text>
                                : !unknown && <Text color="secondary">{t('ws.market.disabled')}</Text>}
                            </VStack>
                          )} />;
                      })}
                    </List>}
                    {tools.length > limit && <Button variant="secondary" label={t('ws.market.showMore')} onClick={() => setLimit(limit + 20)} />}
                  </VStack>
                )}
              </ScrollableArea>
            )}
          </VStack>
        </LayoutContent>
      )}
      footer={data && (
        <LayoutFooter hasDivider>
          <VStack gap={3}>
            {install.isError && <Banner status="error" title={t('ws.market.error')} />}
            {data.auth_type === 'none' && <Text weight="bold">{t('ws.market.noAuth')}</Text>}
            {item ? (
              item.auth_type !== 'none' && <MarketAccount client={client} item={item} refresh={() => { install.reset(); return refresh(); }} />
            ) : (
              <HStack gap={4} vAlign="center" hAlign="end">
                {data.auth_type !== 'none' && (
                  <VStack style={{ flex: 1, minWidth: 0 }}><Text color="secondary">{t('ws.market.consent')}</Text></VStack>
                )}
                <Button variant="primary" label={t(data.auth_type === 'none' ? 'ws.market.add' : 'ws.cx.connect')}
                  isLoading={install.isPending} isDisabled={install.isPending} onClick={() => install.mutate()} />
              </HStack>
            )}
          </VStack>
        </LayoutFooter>
      )}
    />
  );
}

function MarketAccount({ client, item, refresh }: { client: Client; item: ConnectorInfo; refresh: () => void }) {
  const t = useText();
  const active = item.auth_status === 'connected';
  const pending = item.has_credential && !active;
  const tone = active ? 'success' : pending ? 'warning' : 'error';
  const action = useMutation({
    mutationFn: async (verb: 'check' | 'start' | 'disconnect') => {
      if (verb === 'start') return startMarketAccount(client, item.id);
      await client.marketAccount(item.id, verb);
    },
    onSettled: refresh,
  });
  return (
    <VStack gap={3} hAlign="start">
      <Text>{t('ws.market.consent')}</Text>
      <HStack role="status" gap={2} vAlign="center">
        <HStack aria-hidden="true" style={{ filter: `drop-shadow(0 0 var(--spacing-1) var(--color-${tone}))` }}>
          <StatusDot variant={tone} label="" />
        </HStack>
        <Text weight="bold">{t(active ? 'ws.sheets.active' : pending ? 'ws.sheets.pending' : 'ws.sheets.disconnected')}</Text>
      </HStack>
      {action.isError && <Banner status="error" title={t('ws.market.error')} />}
      <HStack gap={2}>
        <Button label={t(item.has_credential ? 'ws.sheets.check' : 'ws.cx.connect')} isDisabled={action.isPending}
          onClick={() => action.mutate(item.has_credential ? 'check' : 'start')} />
        {item.has_credential && <Button label={t('disconnectConnector')} variant="secondary" isDisabled={action.isPending}
          onClick={() => action.mutate('disconnect')} />}
      </HStack>
    </VStack>
  );
}
