import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Building2, Crown, Users, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import { useMe, useUpdateProfile } from './data';
import { Block, PageFailed, PageSkeleton, SaveBar, SaveStatus, SettingsPage, useSaveShortcut } from './parts';
import { useText, type Text as Translate } from './text';

const NAME_LIMIT = 255;

/** Settings › Profile. The display name is the one thing Identity lets a person change. */
export function Profile({ client, identity }: { client: Client; identity: WorkspaceIdentity }) {
  const t = useText();
  const me = useMe(client);
  if (me.isPending) return <PageSkeleton title={t('st.profile')} />;
  if (me.isError) return <PageFailed title={t('st.profile')} retry={() => void me.refetch()} />;
  return <ProfileForm client={client} identity={identity} me={me.data} />;
}

interface Role { id: string; icon: LucideIcon; label: string; scope: string; accent?: boolean }

/** The organization role first, then one entry per group. */
function rolesOf(identity: WorkspaceIdentity, t: Translate): Role[] {
  const scopes = identity.scopes.scopes ?? [];
  const organization = scopes.find((scope) => scope.scope_type === 'ORG')?.label || 'kAI';
  const admin = identity.scopes.org_role === 'ORG_ADMIN';
  const memberships = identity.profile.group_memberships ?? [];
  return [
    {
      id: 'org', icon: admin ? Crown : Building2, accent: admin, scope: t('st.scope.org'),
      label: admin ? t('st.role.orgAdmin') : t('st.role.member', { name: organization }),
    },
    ...scopes.filter((scope) => scope.scope_type === 'GROUP').map((group): Role => ({
      id: group.scope_id, icon: Users, scope: t('st.scope.group'),
      label: t(memberships.find((item) => item.group_id === group.scope_id)?.role === 'GROUP_ADMIN' ? 'st.role.groupAdmin' : 'st.role.member', { name: group.label }),
    })),
  ];
}

function ProfileForm({ client, identity, me }: { client: Client; identity: WorkspaceIdentity; me: NonNullable<ReturnType<typeof useMe>['data']> }) {
  const t = useText();
  const save = useUpdateProfile(client);
  const saved = me.full_name ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const value = draft ?? saved;
  const tooLong = [...value].length > NAME_LIMIT;
  const changed = draft !== null && draft.trim() !== saved;
  const shown = (saved || me.username).trim();
  const roles = rolesOf(identity, t);

  // "Display name saved" stays a few seconds, and goes as soon as the name is edited again.
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 4000);
    return () => clearTimeout(id);
  }, [done]);

  function edit(next: string) {
    setDone(false);
    setFailed(false);
    setDraft(next);
  }

  function discard() {
    setFailed(false);
    setDraft(null);
  }

  function submit() {
    if (!changed || tooLong || save.isPending) return;
    setFailed(false);
    save.mutate(draft!.trim(), {
      onSuccess: () => { setDraft(null); setDone(true); },
      onError: () => setFailed(true),
    });
  }
  useSaveShortcut(submit);

  return (
    <SettingsPage title={t('st.profile')} text={t('st.profile.text')}
      bar={changed ? (
        <SaveBar count={1} reason={t('st.displayName.changed')} isValid={!tooLong} isSaving={save.isPending} failure={failed ? t('st.saveFailed') : undefined}
          onDiscard={discard} onSave={submit} />
      ) : undefined}>
      <HStack gap={4} vAlign="center">
        <Avatar name={shown} size={64} tooltip={false} />
        <VStack gap={2}>
          <Text type="large" weight="semibold">{shown}</Text>
          <HStack gap={2} wrap="wrap">
            {roles.map(({ id, icon, label, accent }) => (
              <Badge key={id} variant={accent ? 'info' : 'neutral'} label={label} icon={accent ? <Icon icon={icon} size="sm" /> : undefined} />
            ))}
          </HStack>
        </VStack>
      </HStack>

      <Block title={t('st.displayName')} description={t('st.displayName.text')}
        status={<SaveStatus state={save.isPending ? 'saving' : done ? 'saved' : 'idle'} saved={t('st.displayName.saved')} />}>
        <VStack maxWidth={360}>
          <TextInput label={t('st.displayName')} isLabelHidden placeholder={me.username} value={value} onChange={edit} onEnter={submit}
            autoComplete="off" status={tooLong ? { type: 'error', message: t('st.displayName.long') } : undefined} />
        </VStack>
      </Block>

      <Block title={t('st.signin')} description={t('st.signin.text')}>
        <Grid columns={{ minWidth: 264, max: 2 }} gap={4}>
          <TextInput label={t('st.username')} value={me.username} isReadOnly onChange={() => undefined} />
          {me.email && <TextInput label={t('st.email')} value={me.email} isReadOnly onChange={() => undefined} />}
        </Grid>
        <Banner status="info" title={t('st.managed')} description={t('st.managed.text')} />
      </Block>

      <Block title={t('st.roles')} description={t('st.roles.text')}>
        <List edge="outset">
          {roles.map(({ id, icon, label, scope }) => (
            <ListItem key={id} itemKey={id} label={label} startContent={<Icon icon={icon} color="secondary" />}
              endContent={<Badge variant="neutral" label={scope} />} />
          ))}
        </List>
      </Block>
    </SettingsPage>
  );
}
