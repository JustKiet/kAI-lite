import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { VStack } from '@astryxdesign/core/Stack';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import type { UseQueryResult } from '@tanstack/react-query';
import { CircleAlert, Eye, EyeOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useText } from '../../workspace/text';
import { useAdmin } from '../context';
import type { Place } from '../data';

/** Shapes where the rows will be, while the list is on its way. */
export function PanelLoading() {
  const t = useText();
  return (
    <VStack gap={2} role="status" aria-busy="true" aria-label={t('loading')}>
      {[0, 1, 2, 3, 4].map((index) => <Skeleton key={index} index={index} height={48} />)}
    </VStack>
  );
}

/** The list could not be read: what happened and a way to try again. */
export function PanelFailed({ retry, title, description }: { retry: () => void; title?: string; description?: string }) {
  const t = useText();
  return (
    <VStack role="alert">
      <EmptyState headingLevel={2} icon={<Icon icon={CircleAlert} size="lg" />} title={title ?? t('ad.failed')}
        description={description ?? (title ? undefined : t('ad.failedText'))}
        actions={<Button label={t('retry')} variant="primary" onClick={retry} />} />
    </VStack>
  );
}

/** What a resource tab shows until its list has arrived: skeleton rows, then the list, or an error with a way to retry. */
export function Loaded({ query, children }: { query: Pick<UseQueryResult<unknown>, 'isPending' | 'isError' | 'refetch'>; children: ReactNode }) {
  if (query.isPending) return <PanelLoading />;
  if (query.isError) return <PanelFailed retry={() => void query.refetch()} />;
  return <>{children}</>;
}

/** The name of the organization or group a tab is about. */
export function usePlaceName(place: Place) {
  const t = useText();
  const { dir } = useAdmin();
  return place.kind === 'org' ? dir.org?.name ?? t('ad.org') : dir.allGroups.find((group) => group.id === place.id)?.name ?? '';
}

/** "Everyone in Northwind", or "Group · Finance": where a shared item is shared. */
export function useSharedWith() {
  const t = useText();
  const { dir } = useAdmin();
  const org = dir.org?.name ?? t('ad.org');
  return (item: { visibility: string; group_id?: string | null }) => item.visibility === 'GROUP'
    ? t('ad.scope.group', { name: dir.allGroups.find((group) => group.id === item.group_id)?.name ?? t('ad.scope.otherGroup') })
    : t('ad.scope.org', { name: org });
}

/**
 * The Visible / Hidden control in a resource table. It is the control for "hidden from members": pressing it flips the
 * flag, so a hidden agent or skill stays usable by admins only (drafts and retired versions).
 */
export function VisibilityToggle({ hidden, name, busy, onToggle }: { hidden: boolean; name: string; busy?: boolean; onToggle: () => void }) {
  const t = useText();
  return (
    <ToggleButton label={t('ad.hidden.toggle', { name })} size="sm" isPressed={hidden} isDisabled={busy}
      icon={<Icon icon={hidden ? EyeOff : Eye} />} onPressedChange={onToggle}>
      {hidden ? t('ad.hidden') : t('ad.visible')}
    </ToggleButton>
  );
}
