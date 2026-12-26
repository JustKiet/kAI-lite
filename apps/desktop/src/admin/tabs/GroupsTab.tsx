import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { pixel } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { CornerDownRight, FolderPlus, Plus, Users } from 'lucide-react';
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import type { AdminGroup } from '../../platform/admin';
import { useShell } from '../../shell/store';
import { toast } from '../../shell/toast';
import { useText } from '../../workspace/text';
import { useAdmin, useAttempt } from '../context';
import { documentsIn, inPlace, useRefreshDirectory, type Place } from '../data';
import { DataTable, fill } from '../DataTable';
import { groupRows, personName, subGroupsOf } from '../model';
import { Confirm, Dash, Intro, RowAction, useTarget } from '../parts';
import { pathFor } from '../routes';

/** The organization's Groups tab (AdminGroups): every group and its sub-groups, and what is shared with each. */
export function GroupsTab() {
  const t = useText();
  const navigate = useNavigate();
  const { client, dir, shared, identity, fresh, openGroup } = useAdmin();
  const refresh = useRefreshDirectory();
  const attempt = useAttempt();
  const removal = useTarget<AdminGroup>();
  const rows = groupRows(dir.allGroups);
  const memberOf = new Set((identity.profile.group_memberships ?? []).map((membership) => membership.group_id));

  // Ctrl+N makes a group from this tab.
  useEffect(() => {
    useShell.getState().setNewItem(() => openGroup({ kind: 'create' }));
    return () => useShell.getState().setNewItem(undefined);
  }, [openGroup]);

  /** "2 agents · 12 documents". Documents are listed to a group's members only, so for others they are left out. */
  function sharedWith(group: AdminGroup) {
    const place: Place = { kind: 'group', id: group.id };
    const counts: [string, number][] = [
      ['ad.shared.agents', inPlace(shared.agents.data, place).length],
      ['ad.shared.skills', inPlace(shared.skills.data, place).length],
      ['ad.shared.connectors', inPlace((shared.connectors.data ?? []).filter((connector) => !connector.is_builtin), place).length],
    ];
    if (memberOf.has(group.id)) counts.push(['ad.shared.documents', documentsIn(shared.documents.data, place).length]);
    const parts = counts.filter(([, count]) => count > 0).map(([id, count]) => t(id, { count }));
    if (parts.length) return parts.join(' · ');
    return t(memberOf.has(group.id) ? 'ad.shared.nothing' : 'ad.shared.nothingVisible');
  }

  return (
    <>
      <VStack gap={6}>
        <Intro text={t('ad.groups.intro')}>
          <Button label={t('ad.newGroup')} variant="primary" icon={<Icon icon={Plus} />} endContent={<Kbd keys="mod+n" />}
            onClick={() => openGroup({ kind: 'create' })} />
        </Intro>

        <DataTable label={t('ad.groups.table')} rows={rows} rowKey={({ group }) => group.id}
          empty={<EmptyState headingLevel={3} isCompact icon={<Icon icon={Users} size="lg" />} title={t('ad.groups.none')} />}
          columns={[
            {
              id: 'group', label: t('ad.col.group'), width: fill(160),
              cell: ({ group, depth }) => (
                <HStack gap={2} vAlign="start" paddingInlineStart={depth === 1 ? 3 : 0}>
                  {depth === 1 && <Icon icon={CornerDownRight} color="tertiary" />}
                  <VStack gap={1}>
                    <HStack gap={2} vAlign="center">
                      <Text weight="medium">{group.name}</Text>
                      {fresh.has(group.id) && <Badge variant="info" label={t('ad.new')} />}
                    </HStack>
                    {group.description && <Text type="supporting" color="secondary">{group.description}</Text>}
                  </VStack>
                </HStack>
              ),
            },
            {
              id: 'members', label: t('ad.col.members'), width: pixel(88), align: 'end',
              cell: ({ group }) => {
                const members = dir.groupMembers[group.id];
                return members ? <Text hasTabularNumbers>{members.length}</Text> : <Dash />;
              },
            },
            {
              id: 'admins', label: t('ad.col.groupAdmins'), width: fill(88),
              cell: ({ group }) => {
                const admins = (dir.groupMembers[group.id] ?? []).filter((member) => member.role === 'GROUP_ADMIN').map(personName).join(', ');
                return admins ? <Text color="secondary">{admins}</Text> : <Dash />;
              },
            },
            {
              id: 'shared', label: t('ad.col.shared'), width: fill(104),
              cell: ({ group }) => <Text color="secondary">{sharedWith(group)}</Text>,
            },
            {
              id: 'actions', srLabel: t('ad.col.actions'), width: pixel(200), align: 'end',
              cell: ({ group, depth }) => (
                <HStack gap={1} hAlign="end">
                  {depth === 0 && <IconButton label={t('ad.row.subgroup', { name: group.name })} tooltip={t('ad.subgroup.addLong')} icon={<Icon icon={FolderPlus} />} variant="ghost" size="sm" onClick={() => openGroup({ kind: 'sub', parent: group })} />}
                  <RowAction name={t('ad.row.edit', { name: group.name })} onClick={() => openGroup({ kind: 'rename', group })}>{t('ad.edit')}</RowAction>
                  <RowAction name={t('ad.row.delete', { name: group.name })} onClick={() => removal.show(group)}>{t('ad.delete')}</RowAction>
                </HStack>
              ),
            },
          ]} />

        <Text type="supporting" color="secondary">{t('ad.groups.note')}</Text>
      </VStack>

      <Confirm isOpen={removal.open} onClose={removal.hide}
        title={t('ad.group.deleteTitle', { name: removal.target?.name ?? '' })}
        description={t(removal.target && subGroupsOf(dir.allGroups, removal.target.id).length ? 'ad.group.deleteTextSub' : 'ad.group.deleteText')}
        confirmLabel={t('ad.group.deleteConfirm')} error={t('ad.group.deleteFailed')}
        onConfirm={() => attempt(async () => {
          if (!removal.target) return;
          await client.deleteGroup(removal.target.id);
          await refresh();
          toast({ tone: 'success', title: t('ad.group.deleted', { name: removal.target.name }) });
          navigate(pathFor({ kind: 'org' }, 'groups'), { replace: true });
        }, t('ad.group.deleteFailed'))} />
    </>
  );
}
