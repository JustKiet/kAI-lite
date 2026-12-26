import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Link } from '@astryxdesign/core/Link';
import { VStack } from '@astryxdesign/core/Stack';
import { pixel } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { AgentRecord } from '../../platform/workspace';
import { useShell } from '../../shell/store';
import { toast } from '../../shell/toast';
import { modelName } from '../../workspace/kit';
import { useText } from '../../workspace/text';
import { useAdmin, useAttempt, useFail } from '../context';
import { inPlace, type Place } from '../data';
import { DataTable, fill } from '../DataTable';
import { Confirm, Filter, Intro, RowAction, useTarget } from '../parts';
import { Loaded, VisibilityToggle, usePlaceName, useSharedWith } from './frame';

type View = 'all' | 'visible' | 'hidden';

/**
 * Agents shared with the organization or a group (AdminAgents). A hidden agent stays usable by admins only, for drafts
 * and retired versions. The editor is the Agents screen: a name opens it there.
 */
export function AgentsTab({ place }: { place: Place }) {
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
  const removal = useTarget<AgentRecord>();
  // The same list the chat's model picker reads.
  const models = useQuery({ queryKey: ['chat-models'], queryFn: client.models });
  const items = inPlace(shared.agents.data, place);
  const hiddenCount = items.filter((item) => item.hidden_from_members).length;
  const rows = items.filter((item) => view === 'all' || (view === 'hidden') === Boolean(item.hidden_from_members));

  // Ctrl+N starts a new agent in the Agents screen.
  useEffect(() => {
    useShell.getState().setNewItem(() => navigate('/agents/new'));
    return () => useShell.getState().setNewItem(undefined);
  }, [navigate]);

  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ['workspace-agents'] }),
    cache.invalidateQueries({ queryKey: ['chat-agents'] }),
  ]);

  /** Flips "hidden from members" at once; the toast offers to put it back. */
  async function setHidden(agent: AgentRecord, hidden: boolean, undo = true) {
    setBusy((now) => new Set(now).add(agent.id));
    try {
      await client.saveAgent(agent.id, { hidden_from_members: hidden });
      await refresh();
      toast({
        tone: 'success', title: t(hidden ? 'ad.agents.nowHidden' : 'ad.agents.nowVisible', { name: agent.name }),
        action: undo ? { label: t('ad.undo'), onPress: () => void setHidden(agent, !hidden, false) } : undefined,
      });
    } catch (error) {
      fail(error, t('ad.agents.failed'));
    } finally {
      setBusy((now) => { const next = new Set(now); next.delete(agent.id); return next; });
    }
  }

  return (
    <>
      <VStack gap={6}>
        <Intro text={t(place.kind === 'org' ? 'ad.agents.introOrg' : 'ad.agents.introGroup', { name })}>
          <Button label={t('ad.agents.new')} variant="primary" icon={<Icon icon={Plus} />} endContent={<Kbd keys="mod+n" />} href="/agents/new" />
        </Intro>
        {items.length > 0 && (
          <Filter<View> label={t('ad.filter.status')} value={view} onChange={setView} items={[
            { id: 'all', label: t('ad.filter.all'), count: items.length },
            { id: 'visible', label: t('ad.filter.visible'), count: items.length - hiddenCount },
            { id: 'hidden', label: t('ad.filter.hidden'), count: hiddenCount },
          ]} />
        )}
        <Loaded query={shared.agents}>
          <DataTable label={t('ad.agents.table')} rows={rows} rowKey={(agent) => agent.id}
            empty={<EmptyState headingLevel={3} isCompact icon={<Icon icon={Bot} size="lg" />} title={t(items.length ? 'ad.agents.noMatch' : 'ad.agents.none')} />}
            columns={[
              {
                id: 'agent', label: t('ad.col.agent'), width: fill(128),
                cell: (agent) => <Link href={`/agents/${encodeURIComponent(agent.id)}`} color="primary" weight="medium">{agent.name}</Link>,
              },
              {
                id: 'model', label: t('ad.col.model'), width: fill(96),
                cell: (agent) => {
                  const model = models.data?.find((item) => item.id === agent.model_name);
                  return <Text color="secondary">{model ? modelName(model) : agent.model_name}</Text>;
                },
              },
              { id: 'shared', label: t('ad.col.sharedWith'), width: fill(120), cell: (agent) => <Text color="secondary">{sharedWith(agent)}</Text> },
              {
                id: 'hidden', label: t('ad.col.hidden'), width: pixel(128),
                cell: (agent) => (
                  <VisibilityToggle hidden={Boolean(agent.hidden_from_members)} name={agent.name} busy={busy.has(agent.id)}
                    onToggle={() => void setHidden(agent, !agent.hidden_from_members)} />
                ),
              },
              {
                id: 'actions', srLabel: t('ad.col.actions'), width: pixel(120), align: 'end',
                cell: (agent) => <RowAction name={t('ad.row.delete', { name: agent.name })} onClick={() => removal.show(agent)}>{t('ad.delete')}</RowAction>,
              },
            ]} />
        </Loaded>
      </VStack>

      <Confirm isOpen={removal.open} onClose={removal.hide}
        title={t('ad.delete.title', { name: removal.target?.name ?? '' })} description={t('ad.agents.deleteText')}
        confirmLabel={t('ad.agents.deleteConfirm')} error={t('ad.delete.failed')}
        onConfirm={() => attempt(async () => {
          if (!removal.target) return;
          await client.deleteAgent(removal.target.id);
          await refresh();
          toast({ tone: 'success', title: t('ad.delete.done', { name: removal.target.name }) });
        }, t('ad.delete.failed'))} />
    </>
  );
}
