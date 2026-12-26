import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { List, ListItem } from '@astryxdesign/core/List';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { pixel } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { useQueryClient } from '@tanstack/react-query';
import { Plug, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Connector, Probe } from '../../platform/workspace';
import { useShell } from '../../shell/store';
import { toast } from '../../shell/toast';
import { connectorIcon } from '../../workspace/kit';
import { useText } from '../../workspace/text';
import { useAdmin, useAttempt, useFail } from '../context';
import { inPlace, type Place } from '../data';
import { DataTable, fill } from '../DataTable';
import { Confirm, Intro, RowAction, SectionHeader, StatusText, useTarget } from '../parts';
import { Loaded, usePlaceName, useSharedWith } from './frame';

/** The hosted connectors the gateway provides. The board describes the three that ship with kAI. */
type Hosted = Connector & { builtin_key?: string | null };
const knownBuiltins = ['documents', 'calendar', 'exa'];
const builtinKey = (connector: Hosted) => connector.builtin_key ?? connector.slug;

/** A probe counts as reachable when the server answered: with its tools, or by asking for a sign-in. */
const reached = (probe: Probe) => probe.status === 'ok' || probe.status === 'unauthorized';

const signIn = (connector: Connector) => connector.auth_type === 'oauth2' ? 'ad.signin.oauth' : connector.auth_type === 'header' ? 'ad.signin.token' : 'ad.signin.none';

/**
 * Servers shared with the organization or a group (AdminConnectors). Each person still connects their own account, and
 * Identity and the connector service never show credentials to admins. How many people have connected is not available,
 * so it is not shown. Server health is checked when an admin asks (Test): the service keeps no history of it.
 */
export function ConnectorsTab({ place }: { place: Place }) {
  const t = useText();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { client, shared } = useAdmin();
  const attempt = useAttempt();
  const fail = useFail();
  const sharedWith = useSharedWith();
  const name = usePlaceName(place);
  // The last Test of each server in this visit; nothing is kept between visits.
  const [checks, setChecks] = useState<Record<string, { probe?: Probe; failed?: boolean; busy?: boolean }>>({});
  const removal = useTarget<Connector>();
  const all = (shared.connectors.data ?? []) as Hosted[];
  const items = inPlace(all.filter((item) => !item.is_builtin), place);
  // Every person has the same hosted connectors, so each is listed once.
  const builtins = all.filter((item) => item.is_builtin).reduce<Hosted[]>(
    (list, item) => list.some((other) => builtinKey(other) === builtinKey(item)) ? list : [...list, item], []);

  // Ctrl+N adds a server in the Connectors screen.
  useEffect(() => {
    useShell.getState().setNewItem(() => navigate('/connectors/new'));
    return () => useShell.getState().setNewItem(undefined);
  }, [navigate]);

  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ['workspace-connectors'] }),
    cache.invalidateQueries({ queryKey: ['workspace-agents'] }),
  ]);

  async function test(connector: Connector) {
    setChecks((now) => ({ ...now, [connector.id]: { ...now[connector.id], busy: true } }));
    try {
      const probe = await client.testConnector(connector.id);
      setChecks((now) => ({ ...now, [connector.id]: { probe } }));
    } catch (error) {
      setChecks((now) => ({ ...now, [connector.id]: { failed: true } }));
      fail(error, t('ad.connectors.testFailed', { name: connector.name }));
    }
  }

  function serverCell(connector: Connector) {
    const check = checks[connector.id];
    if (!check?.probe && !check?.failed) return <StatusText variant="neutral" label={t('ad.server.unchecked')} />;
    if (check.failed || !check.probe) return <StatusText variant="error" label={t('ad.server.down')} />;
    if (reached(check.probe)) return <StatusText variant="success" label={t('ad.server.up')} />;
    return (
      <VStack gap={1}>
        <StatusText variant="error" label={t('ad.server.down')} />
        <Text type="supporting" color="secondary">{check.probe.error ?? check.probe.status.replaceAll('_', ' ')}</Text>
      </VStack>
    );
  }

  return (
    <>
      <VStack gap={6}>
        <Intro text={t(place.kind === 'org' ? 'ad.connectors.introOrg' : 'ad.connectors.introGroup', { name })}>
          <Button label={t('ad.connectors.new')} variant="primary" icon={<Icon icon={Plus} />} endContent={<Kbd keys="mod+n" />} href="/connectors/new" />
        </Intro>

        <Loaded query={shared.connectors}>
          <DataTable label={t('ad.connectors.table')} rows={items} rowKey={(connector) => connector.id}
            empty={<EmptyState headingLevel={3} isCompact icon={<Icon icon={Plug} size="lg" />} title={t('ad.connectors.none')} />}
            columns={[
              {
                id: 'connector', label: t('ad.col.connector'), width: fill(120),
                cell: (connector) => (
                  <VStack gap={1}>
                    <Text weight="medium">{connector.name}</Text>
                    <Text type="supporting" color="secondary">{`${connector.slug} · ${t('ad.connectors.tools', { count: connector.tools?.length ?? 0 })}`}</Text>
                  </VStack>
                ),
              },
              { id: 'shared', label: t('ad.col.sharedWith'), width: fill(104), cell: (connector) => <Text color="secondary">{sharedWith(connector)}</Text> },
              { id: 'signin', label: t('ad.col.signin'), width: pixel(80), cell: (connector) => <Text color="secondary">{t(signIn(connector))}</Text> },
              { id: 'server', label: t('ad.col.server'), width: fill(112), cell: serverCell },
              {
                id: 'actions', srLabel: t('ad.col.actions'), width: pixel(232), align: 'end',
                cell: (connector) => {
                  const busy = Boolean(checks[connector.id]?.busy);
                  return (
                    <HStack gap={1} hAlign="end">
                      <RowAction name={t('ad.row.test', { name: connector.name })} isDisabled={busy} onClick={() => void test(connector)}>{t(busy ? 'ad.testing' : 'ad.test')}</RowAction>
                      <RowAction name={t('ad.row.edit', { name: connector.name })} href={`/connectors/${encodeURIComponent(connector.id)}`}>{t('ad.edit')}</RowAction>
                      <RowAction name={t('ad.row.remove', { name: connector.name })} onClick={() => removal.show(connector)}>{t('ad.connectors.remove')}</RowAction>
                    </HStack>
                  );
                },
              },
            ]} />
        </Loaded>

        {place.kind === 'org' && builtins.length > 0 && (
          <VStack gap={3}>
            <SectionHeader title={t('ad.builtin.title')} />
            <List hasDividers>
              {builtins.map((connector) => {
                const key = builtinKey(connector);
                const known = knownBuiltins.includes(key);
                return (
                  <ListItem
                    key={connector.id}
                    itemKey={connector.id}
                    label={known ? t(`ad.builtin.${key}.name`) : connector.name}
                    description={<Text type="supporting" color="secondary">{known ? t(`ad.builtin.${key}.text`) : connector.description}</Text>}
                    startContent={<Icon icon={connectorIcon(connector)} color="secondary" />}
                  />
                );
              })}
            </List>
          </VStack>
        )}
      </VStack>

      <Confirm isOpen={removal.open} onClose={removal.hide}
        title={t('ad.remove.connectorTitle', { name: removal.target?.name ?? '' })} description={t('ad.connectors.removeText')}
        confirmLabel={t('ad.connectors.removeConfirm')} error={t('ad.delete.failed')}
        onConfirm={() => attempt(async () => {
          if (!removal.target) return;
          await client.deleteConnector(removal.target.id);
          await refresh();
          toast({ tone: 'success', title: t('ad.connectors.removed', { name: removal.target.name }) });
        }, t('ad.delete.failed'))} />
    </>
  );
}
