import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { pixel } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { Plus, SearchX } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Invitation, OrgMember } from '../../platform/admin';
import { useShell } from '../../shell/store';
import { toast } from '../../shell/toast';
import { useDate, useText } from '../../workspace/text';
import { useAdmin, useAttempt } from '../context';
import { useRefreshDirectory } from '../data';
import { DataTable, fill } from '../DataTable';
import { InviteDialog } from '../dialogs';
import { groupsByPerson, inviter, pageOf, personName, roleLabelId } from '../model';
import { Confirm, Dash, Intro, OptionMenu, Person, RowAction, SearchBox, SectionHeader, includes, useTarget } from '../parts';

const pageSize = 10;
type RoleFilter = 'all' | 'ORG_ADMIN' | 'MEMBER';
type Change = { member: OrgMember; role: 'MEMBER' | 'ORG_ADMIN' };

/** The organization's Members tab (AdminMembers): pending invitations, then everyone in the organization. */
export function MembersTab() {
  const t = useText();
  const date = useDate();
  const { client, dir, me } = useAdmin();
  const refresh = useRefreshDirectory();
  const attempt = useAttempt();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [filter, setFilter] = useState<RoleFilter>('all');
  const [showRemoved, setShowRemoved] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const role = useTarget<Change>();
  const removal = useTarget<OrgMember>();
  const reactivation = useTarget<OrgMember>();
  const revocation = useTarget<Invitation>();

  // Ctrl+N invites someone from this tab.
  useEffect(() => {
    useShell.getState().setNewItem(() => setInviteOpen(true));
    return () => useShell.getState().setNewItem(undefined);
  }, []);

  const org = dir.org?.name ?? t('ad.org');
  const active = dir.members.filter((member) => member.status === 'active');
  const removed = dir.members.length - active.length;
  const groups = useMemo(() => groupsByPerson(dir.allGroups, dir.groupMembers), [dir.allGroups, dir.groupMembers]);
  const shown = dir.members.filter((member) => (showRemoved || member.status === 'active') && (filter === 'all' || member.role === filter)
    && includes(search, personName(member), member.email));
  const view = pageOf(shown, page, pageSize);
  const filtering = filter !== 'all' || search.trim() !== '';
  const roleOptions = [
    { id: 'MEMBER', label: t('ad.role.member'), description: t('ad.role.memberText') },
    { id: 'ORG_ADMIN', label: t('ad.role.orgAdmin'), description: t('ad.role.orgAdminText') },
  ];
  const groupNames = (ids: string[]) => ids.map((id) => dir.allGroups.find((group) => group.id === id)?.name).filter(Boolean).join(', ');
  const clear = () => { setFilter('all'); setSearch(''); setPage(1); };

  return (
    <>
      <VStack gap={6}>
        <Intro text={t('ad.members.intro')}>
          <Button label={t('ad.invite.open')} variant="primary" icon={<Icon icon={Plus} />} endContent={<Kbd keys="mod+n" />}
            onClick={() => setInviteOpen(true)} />
        </Intro>

        <VStack gap={3}>
          <SectionHeader title={t('ad.invited.title', { count: dir.invitations.length })} />
          {dir.invitationsFailed && (
            <Banner status="warning" title={t('ad.invited.failed')}
              endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={dir.retry} />} />
          )}
          {dir.invitations.length > 0 ? (
            <DataTable label={t('ad.invited.table')} rows={dir.invitations} rowKey={(invitation) => invitation.id} columns={[
              {
                id: 'email', label: t('ad.col.email'), width: fill(208),
                cell: (invitation) => (
                  <VStack gap={1}>
                    <Text maxLines={1}>{invitation.email}</Text>
                    {invitation.account_created && <Text type="supporting" color="secondary">{t('ad.invited.accountCreated')}</Text>}
                  </VStack>
                ),
              },
              {
                id: 'groups', label: t('ad.col.groups'), width: fill(104),
                cell: (invitation) => {
                  const names = groupNames(invitation.group_ids);
                  return names ? <Text color="secondary">{names}</Text> : <Dash />;
                },
              },
              { id: 'role', label: t('ad.col.role'), width: pixel(128), cell: (invitation) => <Text>{t(roleLabelId(invitation.role))}</Text> },
              {
                id: 'invited', label: t('ad.col.invited'), width: fill(120),
                // The date, and who invited below it, so the date never breaks across lines.
                cell: (invitation) => {
                  const by = inviter(invitation, dir.members);
                  return (
                    <VStack gap={0}>
                      <Text color="secondary" hasTabularNumbers textWrap="nowrap">{date(invitation.created_at)}</Text>
                      {by && <Text type="supporting" color="secondary">{by}</Text>}
                    </VStack>
                  );
                },
              },
              {
                id: 'actions', srLabel: t('ad.col.actions'), width: pixel(120), align: 'end',
                cell: (invitation) => (
                  <RowAction name={t('ad.row.revoke', { name: invitation.email })} onClick={() => revocation.show(invitation)}>{t('ad.revoke')}</RowAction>
                ),
              },
            ]} />
          ) : !dir.invitationsFailed && <Text type="supporting" color="secondary">{t('ad.invited.none')}</Text>}
        </VStack>

        <VStack gap={3}>
          <SectionHeader title={t('ad.members.title', { count: active.length })}>
            <OptionMenu toolbar label={t('ad.filter.label')} value={filter} onChange={(value) => { setFilter(value as RoleFilter); setPage(1); }} options={[
              { id: 'all', label: t('ad.filter.allRoles') },
              { id: 'ORG_ADMIN', label: t('ad.role.orgAdmins') },
              { id: 'MEMBER', label: t('ad.role.members') },
            ]} />
            {removed > 0 && (
              <CheckboxInput label={t('ad.showRemoved', { count: removed })} value={showRemoved}
                onChange={(on) => { setShowRemoved(on); setPage(1); }} />
            )}
            <SearchBox label={t('ad.search.members')} value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
          </SectionHeader>

          <DataTable label={t('ad.members.table')} rows={view.rows} rowKey={(member) => member.user_id}
            paging={{ page: view.page, pageSize, total: view.total, onPage: setPage, label: t('ad.paging') }}
            empty={(
              <EmptyState headingLevel={3} isCompact icon={<Icon icon={SearchX} size="lg" />} title={t('ad.members.none')}
                actions={filtering ? <Button label={t('ad.filter.clear')} variant="secondary" onClick={clear} /> : undefined} />
            )}
            columns={[
              {
                id: 'name', label: t('ad.col.name'), width: fill(208),
                cell: (member) => <Person person={member} you={member.user_id === me} quiet={member.status === 'deactivated'} />,
              },
              {
                id: 'role', label: t('ad.col.role'), width: pixel(168),
                cell: (member) => {
                  if (member.status === 'deactivated') {
                    return (
                      <HStack gap={2} vAlign="center">
                        <Text color="secondary">{t(roleLabelId(member.role))}</Text>
                        <Badge variant="neutral" label={t('ad.removed')} />
                      </HStack>
                    );
                  }
                  if (member.user_id === me) {
                    return (
                      <VStack gap={1}>
                        <Text>{t(roleLabelId(member.role))}</Text>
                        <Text type="supporting" color="secondary">{t('ad.role.own')}</Text>
                      </VStack>
                    );
                  }
                  return (
                    <OptionMenu label={t('ad.role.of', { name: personName(member) })} value={member.role} options={roleOptions}
                      onChange={(next) => role.show({ member, role: next as Change['role'] })} />
                  );
                },
              },
              {
                id: 'groups', label: t('ad.col.groups'), width: fill(120),
                cell: (member) => {
                  const names = (groups.get(member.user_id) ?? []).join(', ');
                  return names ? <Text color="secondary">{names}</Text> : <Dash />;
                },
              },
              {
                id: 'actions', srLabel: t('ad.col.actions'), width: pixel(152), align: 'end',
                cell: (member) => {
                  if (member.status === 'deactivated') {
                    return <RowAction name={t('ad.row.reactivate', { name: personName(member) })} onClick={() => reactivation.show(member)}>{t('ad.reactivate')}</RowAction>;
                  }
                  return member.user_id === me ? null
                    : <RowAction name={t('ad.row.remove', { name: personName(member) })} onClick={() => removal.show(member)}>{t('ad.remove')}</RowAction>;
                },
              },
            ]} />
        </VStack>
      </VStack>

      <InviteDialog isOpen={inviteOpen} onClose={() => setInviteOpen(false)} />

      <Confirm isOpen={role.open} onClose={role.hide} danger={false}
        title={role.target?.role === 'ORG_ADMIN' ? t('ad.role.promoteTitle', { name: personName(role.target.member) })
          : t('ad.role.demoteTitle', { name: role.target ? personName(role.target.member) : '' })}
        description={role.target?.role === 'ORG_ADMIN' ? t('ad.role.promoteText', { org }) : t('ad.role.demoteText')}
        confirmLabel={role.target?.role === 'ORG_ADMIN' ? t('ad.role.promote') : t('ad.role.demote')} error={t('ad.role.failed')}
        onConfirm={() => attempt(async () => {
          if (!role.target) return;
          await client.changeOrgRole(role.target.member.user_id, role.target.role);
          await refresh();
          toast({ tone: 'success', title: t(role.target.role === 'ORG_ADMIN' ? 'ad.role.promoted' : 'ad.role.demoted', { name: personName(role.target.member) }) });
        }, t('ad.role.failed'))} />

      <Confirm isOpen={removal.open} onClose={removal.hide}
        title={t('ad.remove.title', { name: removal.target ? personName(removal.target) : '' })} description={t('ad.remove.text', { org })}
        confirmLabel={t('ad.remove.confirm')} error={t('ad.remove.failed')}
        onConfirm={() => attempt(async () => {
          if (!removal.target) return;
          await client.removeOrgMember(removal.target.user_id);
          await refresh();
          toast({ tone: 'success', title: t('ad.remove.done', { name: personName(removal.target) }) });
        }, t('ad.remove.failed'))} />

      <Confirm isOpen={reactivation.open} onClose={reactivation.hide} danger={false}
        title={t('ad.reactivate.title', { name: reactivation.target ? personName(reactivation.target) : '' })}
        description={t('ad.reactivate.text', { org })} confirmLabel={t('ad.reactivate.confirm')} error={t('ad.reactivate.failed')}
        onConfirm={() => attempt(async () => {
          if (!reactivation.target) return;
          await client.reactivateOrgMember(reactivation.target.user_id);
          await refresh();
          toast({ tone: 'success', title: t('ad.reactivate.done', { name: personName(reactivation.target) }) });
        }, t('ad.reactivate.failed'))} />

      <Confirm isOpen={revocation.open} onClose={revocation.hide}
        title={t('ad.revoke.title', { email: revocation.target?.email ?? '' })} description={t('ad.revoke.text')}
        confirmLabel={t('ad.revoke.confirm')} error={t('ad.revoke.failed')}
        onConfirm={() => attempt(async () => {
          if (!revocation.target) return;
          await client.revokeInvitation(revocation.target.id);
          await refresh();
          toast({ tone: 'success', title: t('ad.revoke.done', { email: revocation.target.email }) });
        }, t('ad.revoke.failed'))} />
    </>
  );
}
