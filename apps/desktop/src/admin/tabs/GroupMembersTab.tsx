import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { pixel } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { Plus, SearchX, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { GroupMember } from '../../platform/admin';
import { useShell } from '../../shell/store';
import { toast } from '../../shell/toast';
import { useText } from '../../workspace/text';
import { useAdmin, useAttempt, useFail } from '../context';
import { useRefreshDirectory } from '../data';
import { DataTable, fill } from '../DataTable';
import { AddMemberDialog } from '../dialogs';
import { pageOf, personName, subGroupsOf } from '../model';
import { Confirm, Intro, OptionMenu, Person, RowAction, SearchBox, includes, useTarget } from '../parts';
import { PanelFailed, PanelLoading } from './frame';

const pageSize = 10;
type GroupRole = 'MEMBER' | 'GROUP_ADMIN';

/** A group's Members tab (AdminGroupMembers): who is in it, their role there, and how they got in. */
export function GroupMembersTab({ groupId }: { groupId: string }) {
  const t = useText();
  const { client, dir, me, access } = useAdmin();
  const refresh = useRefreshDirectory();
  const attempt = useAttempt();
  const fail = useFail();
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const removal = useTarget<GroupMember>();
  const group = dir.allGroups.find((item) => item.id === groupId);
  const members = dir.groupMembers[groupId];
  const subs = subGroupsOf(dir.allGroups, groupId);

  // Ctrl+N adds a member from this tab.
  useEffect(() => {
    useShell.getState().setNewItem(() => setAdding(true));
    return () => useShell.getState().setNewItem(undefined);
  }, []);

  if (!group) return null;
  if (dir.groupMembersFailed[groupId]) return <PanelFailed title={t('ad.gm.failed')} retry={dir.retry} />;
  if (!members) return <PanelLoading />;

  const shown = members.filter((member) => includes(search, personName(member), member.email));
  const view = pageOf(shown, page, pageSize);
  const roleOptions = [
    { id: 'MEMBER', label: t('ad.role.member') },
    { id: 'GROUP_ADMIN', label: t('ad.role.groupAdmin'), description: t('ad.role.groupAdminText', { name: group.name }) },
  ];
  const nameOf = (member: GroupMember) => personName(member);

  /** The role changes at once, and the toast offers to undo it. */
  async function setRole(member: GroupMember, role: GroupRole, undo = true) {
    const previous = member.role;
    try {
      await client.changeGroupRole(groupId, member.user_id, role);
    } catch (error) {
      fail(error, t('ad.gm.roleFailed'));
      return;
    }
    await refresh();
    toast({
      tone: 'success',
      title: t(role === 'GROUP_ADMIN' ? 'ad.gm.promoted' : 'ad.gm.demoted', { name: nameOf(member), group: group!.name }),
      action: undo ? { label: t('ad.undo'), onPress: () => void setRole(member, previous, false) } : undefined,
    });
  }

  const leaving = removal.target?.user_id === me;
  const losesAdmin = leaving && !access.orgAdmin && removal.target?.role === 'GROUP_ADMIN';

  return (
    <>
      <VStack gap={6}>
        <Intro text={`${t('ad.gm.intro', { name: group.name })}${subs.length > 0 ? ` ${t('ad.gm.introSub', { count: subs.length, names: subs.map((sub) => sub.name).join(', ') })}` : ''}`}>
          <Button label={t('ad.gm.add')} variant="primary" icon={<Icon icon={Plus} />} endContent={<Kbd keys="mod+n" />} onClick={() => setAdding(true)} />
        </Intro>

        <VStack gap={3}>
          <HStack hAlign="end">
            <SearchBox label={t('ad.search.members')} value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
          </HStack>
          <DataTable label={t('ad.gm.table', { name: group.name })} rows={view.rows} rowKey={(member) => member.user_id}
            paging={{ page: view.page, pageSize, total: view.total, onPage: setPage, label: t('ad.paging') }}
            empty={members.length ? (
              <EmptyState headingLevel={3} isCompact icon={<Icon icon={SearchX} size="lg" />} title={t('ad.members.none')}
                actions={<Button label={t('ad.filter.clear')} variant="secondary" onClick={() => { setSearch(''); setPage(1); }} />} />
            ) : <EmptyState headingLevel={3} isCompact icon={<Icon icon={Users} size="lg" />} title={t('ad.gm.none', { name: group.name })} />}
            columns={[
              {
                id: 'name', label: t('ad.col.name'), width: fill(208),
                cell: (member) => <Person person={member} you={member.user_id === me} />,
              },
              {
                id: 'role', label: t('ad.col.roleIn', { name: group.name }), width: pixel(168),
                cell: (member) => member.user_id === me
                  ? <Text>{t(member.role === 'GROUP_ADMIN' ? 'ad.role.groupAdmin' : 'ad.role.member')}</Text>
                  : (
                    <OptionMenu label={t('ad.role.of', { name: nameOf(member) })} value={member.role} options={roleOptions}
                      onChange={(next) => void setRole(member, next as GroupRole)} />
                  ),
              },
              {
                id: 'membership', label: t('ad.col.membership'), width: fill(120),
                cell: (member) => <Text color="secondary">{t(member.source === 'IDP' ? 'ad.source.idp' : 'ad.source.manual')}</Text>,
              },
              {
                id: 'actions', srLabel: t('ad.col.actions'), width: pixel(144), align: 'end',
                cell: (member) => {
                  const self = member.user_id === me;
                  return (
                    <RowAction name={self ? t('ad.row.leave', { name: group.name }) : t('ad.row.remove', { name: nameOf(member) })}
                      onClick={() => removal.show(member)}>
                      {t(self ? 'ad.gm.leave' : 'ad.remove')}
                    </RowAction>
                  );
                },
              },
            ]} />
        </VStack>
      </VStack>

      <AddMemberDialog group={group} isOpen={adding} onClose={() => setAdding(false)} />

      <Confirm isOpen={removal.open} onClose={removal.hide}
        title={leaving ? t('ad.leave.title', { group: group.name }) : t('ad.gm.removeTitle', { name: removal.target ? nameOf(removal.target) : '', group: group.name })}
        description={leaving ? t(losesAdmin ? 'ad.leave.textAdmin' : 'ad.leave.text', { group: group.name }) : t('ad.gm.removeText', { group: group.name })}
        confirmLabel={leaving ? t('ad.leave.confirm') : t('ad.gm.removeConfirm')} error={t(leaving ? 'ad.leave.failed' : 'ad.gm.removeFailed')}
        onConfirm={() => attempt(async () => {
          if (!removal.target) return;
          await client.removeGroupMember(groupId, removal.target.user_id);
          // Leaving changes what this window may administer: sync the roles again so the views follow.
          if (leaving) await client.refreshAccess().catch(() => undefined);
          await refresh();
          toast({ tone: 'success', title: leaving ? t('ad.leave.done', { group: group.name }) : t('ad.gm.removed', { name: nameOf(removal.target), group: group.name }) });
        }, t('ad.gm.removeFailed'))} />
    </>
  );
}
