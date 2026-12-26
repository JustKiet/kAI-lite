import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Building2, CornerDownRight, Plus, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { useText } from '../workspace/text';
import { useAdmin } from './context';
import type { Place } from './data';
import { groupRows } from './model';
import { carryTab, pathFor, samePlace, type Tab } from './routes';

const count = (value: number) => <Text type="supporting" color="secondary" hasTabularNumbers>{value}</Text>;

/**
 * The list side of Admin: the organization, then its groups with their sub-groups beneath. An organization admin sees all
 * of them; a group admin sees only the groups they administer and no organization row. Moving between places keeps the
 * tab where the next place has it, so Knowledge stays Knowledge.
 */
export function Pane({ place, tab }: { place: Place; tab: Tab }) {
  const t = useText();
  const { access, dir, openGroup } = useAdmin();
  const rows = groupRows(dir.groups);
  const orgPlace: Place = { kind: 'org' };
  const activeMembers = dir.members.filter((member) => member.status === 'active').length;
  const label = (text: string) => <Text type="supporting" weight="medium">{text}</Text>;

  let body: ReactNode;
  if (dir.pending) {
    body = (
      <VStack gap={2} role="status" aria-busy="true" aria-label={t('loading')}>
        {[0, 1, 2, 3, 4, 5].map((index) => <Skeleton key={index} index={index} height={40} />)}
      </VStack>
    );
  } else if (dir.failed && !dir.org && !dir.groups.length) {
    body = (
      <VStack role="alert">
        <Banner status="error" title={t('ad.pane.failed')}
          endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={dir.retry} />} />
      </VStack>
    );
  } else {
    body = (
      <VStack gap={3}>
        {access.orgAdmin && (
          <List edge="outset" header={label(t('ad.pane.org'))}>
            <ListItem
              itemKey="org"
              href={pathFor(orgPlace, carryTab(orgPlace, tab))}
              label={dir.org?.name ?? t('ad.org')}
              startContent={<Icon icon={Building2} color="secondary" />}
              endContent={dir.members.length ? count(activeMembers) : undefined}
              isSelected={samePlace(place, orgPlace)}
            />
          </List>
        )}
        {rows.length > 0 ? (
          <List edge="outset" header={label(t('ad.pane.groups'))}>
            {rows.map(({ group, depth }) => {
              const target: Place = { kind: 'group', id: group.id };
              const members = dir.groupMembers[group.id]?.length;
              return (
                <ListItem
                  key={group.id}
                  itemKey={group.id}
                  href={pathFor(target, carryTab(target, tab))}
                  label={group.name}
                  startContent={depth === 1
                    ? <HStack paddingInlineStart={3}><Icon icon={CornerDownRight} color="tertiary" /></HStack>
                    : <Icon icon={Users} color="secondary" />}
                  endContent={members != null ? count(members) : undefined}
                  isSelected={samePlace(place, target)}
                />
              );
            })}
          </List>
        ) : (
          <VStack gap={1}>
            {label(t('ad.pane.groups'))}
            <Text type="supporting" color="secondary">{t(access.orgAdmin ? 'ad.pane.noGroups' : 'ad.pane.noneYours')}</Text>
          </VStack>
        )}
      </VStack>
    );
  }

  return (
    <Layout
      height="fill"
      header={(
        <LayoutHeader hasDivider padding={3}>
          <HStack gap={2} vAlign="center">
            <StackItem size="fill"><Heading level={2}>{t('ad.title')}</Heading></StackItem>
            {access.orgAdmin && (
              <Button label={t('ad.newGroup')} variant="primary" size="sm" icon={<Icon icon={Plus} />} onClick={() => openGroup({ kind: 'create' })} />
            )}
          </HStack>
        </LayoutHeader>
      )}
      content={<LayoutContent padding={3}>{body}</LayoutContent>}
    />
  );
}
