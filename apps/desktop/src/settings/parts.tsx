import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { useHotkeys } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Check, CircleAlert } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { PageHeader } from '../shell/Page';
import { modKey } from '../shell/preferences';
import { useUntilExited } from '../shell/exit';
import { useText } from './text';

/** A dialog or a confirmation is open: Ctrl or Command and S stay quiet under it. */
const dialogOpen = () => document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]') !== null;

/** Ctrl or Command and S run `onSave` on a page that has a save bar, also from inside a field. */
export function useSaveShortcut(onSave: () => void) {
  useHotkeys([{ keys: 'mod+s', allowInInputs: true, onPress: () => { if (!dialogOpen()) onSave(); } }]);
}

/**
 * One settings page: the screen's one `<h1>` (the section's name, under a "Settings" crumb), the blocks of the page, and,
 * while there is something to save, the save bar in the footer.
 */
export function SettingsPage({ title, text, bar, wide, children }: {
  title: string;
  /** One line under the header on what the page is for. */
  text?: string;
  /** The `SaveBar`, or nothing while there are no unsaved changes. */
  bar?: ReactNode;
  /** Keyboard lists shortcuts in two columns, so it takes a wider page. */
  wide?: boolean;
  children: ReactNode;
}) {
  const t = useText();
  return (
    <Layout
      height="fill"
      header={<PageHeader crumbs={[{ label: t('settings'), to: '/settings' }]} title={title} />}
      content={(
        <LayoutContent padding={6}>
          <VStack gap={6} maxWidth={wide ? 960 : 720}>
            {text != null && <Text color="secondary">{text}</Text>}
            {children}
          </VStack>
        </LayoutContent>
      )}
      footer={bar}
    />
  );
}

/**
 * A block of a page: a heading, a line on what it is for, and a status at the end of the heading row. Blocks after the
 * first start under a hairline. It is a named region, so a screen reader can jump to it.
 */
export function Block({ title, description, status, first, children }: {
  title: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  first?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <VStack as="section" gap={6} aria-labelledby={id}>
      {!first && <Divider />}
      <VStack gap={4}>
        <HStack gap={3} vAlign="center">
          <StackItem size="fill">
            <VStack gap={1}>
              <Text as="h2" type="large" weight="semibold" id={id}>{title}</Text>
              {description != null && <Text color="secondary">{description}</Text>}
            </VStack>
          </StackItem>
          {status}
        </HStack>
        {children}
      </VStack>
    </VStack>
  );
}

type Dot = 'success' | 'warning' | 'error' | 'accent' | 'neutral';

/** A status as a coloured dot and its word. The dot is decoration: the word carries the meaning. */
export function StatusLabel({ variant, label, quiet }: { variant: Dot; label: string; quiet?: boolean }) {
  return (
    <HStack gap={2} vAlign="center">
      <HStack aria-hidden="true" vAlign="center"><StatusDot variant={variant} label={label} /></HStack>
      <Text type={quiet ? 'supporting' : 'body'}>{label}</Text>
    </HStack>
  );
}

/** "Saving…" then "Saved", at the end of a block's heading row. Always mounted, so a change is announced. */
export function SaveStatus({ state, saved }: { state: 'idle' | 'saving' | 'saved'; saved: string }) {
  const t = useText();
  return (
    <HStack gap={2} vAlign="center" role="status">
      {state === 'saving' && (
        <>
          <Spinner size="sm" />
          <Text type="supporting" color="secondary">{t('st.saving')}</Text>
        </>
      )}
      {state === 'saved' && (
        <>
          <Icon icon={Check} size="sm" color="success" />
          <Text type="supporting" color="secondary">{saved}</Text>
        </>
      )}
    </HStack>
  );
}

/**
 * The bar at the foot of a page while it holds changes that are not saved: how many and what, Discard, and Save (also
 * Ctrl or Command and S). A failed save is said here, where the person is looking, until the next try.
 */
export function SaveBar({ count, reason, onDiscard, onSave, isSaving, isValid = true, failure }: {
  count: number;
  /** What changed, in a few words: "Time zone and city changed". */
  reason: string;
  onDiscard: () => void;
  onSave: () => void;
  isSaving?: boolean;
  /** False while a field holds a value that would be refused: Save stays off. */
  isValid?: boolean;
  /** Said under the count after a save was refused, until the next try. */
  failure?: string;
}) {
  const t = useText();
  return (
    <LayoutFooter hasDivider padding={3}>
      <HStack gap={3} vAlign="center" wrap="wrap">
        <StackItem size="fill">
          <VStack gap={1}>
            <HStack gap={2} vAlign="center" role="status">
              <HStack aria-hidden="true" vAlign="center"><StatusDot variant="warning" label={t('st.unsaved', { count })} /></HStack>
              <Text weight="medium">{t('st.unsaved', { count })}</Text>
              {reason && <Text color="secondary">{t('st.bar.reason', { reason })}</Text>}
            </HStack>
            {failure && (
              <HStack gap={2} vAlign="center" role="alert">
                <Icon icon={CircleAlert} size="sm" color="error" />
                <Text type="supporting" color="primary">{failure}</Text>
              </HStack>
            )}
          </VStack>
        </StackItem>
        <HStack gap={2} vAlign="center">
          <Button label={t('st.discard')} variant="ghost" size="sm" isDisabled={isSaving} onClick={onDiscard} />
          <Button label={t('save')} variant="primary" size="sm" isLoading={isSaving} isDisabled={!isValid}
            tooltip={`${t('shortcuts.save')} (${modKey === '⌘' ? '⌘S' : `${modKey}+S`})`} aria-keyshortcuts="Control+S Meta+S" onClick={onSave} />
        </HStack>
      </HStack>
    </LayoutFooter>
  );
}

/** What stands in for a page while it loads: the real header, and shapes where the blocks will be. */
export function PageSkeleton({ title }: { title: string }) {
  const t = useText();
  return (
    <SettingsPage title={title}>
      <VStack gap={6} role="status" aria-busy="true" aria-label={t('loading')}>
        {[0, 1, 2].map((index) => (
          <VStack key={index} gap={3}>
            <Skeleton width={160} height={16} index={index} />
            <Skeleton width="60%" height={12} index={index + 1} />
            <Skeleton height={index === 1 ? 72 : 104} index={index + 2} />
          </VStack>
        ))}
      </VStack>
    </SettingsPage>
  );
}

/** The page could not load: say so, and offer another try. The header stays, so it is clear where the person is. */
export function PageFailed({ title, retry }: { title: string; retry: () => void }) {
  const t = useText();
  return (
    <SettingsPage title={title}>
      <VStack role="alert">
        <Banner status="error" title={t('st.loadFailed')} description={t('st.loadFailedHint')}
          endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={retry} />} />
      </VStack>
    </SettingsPage>
  );
}

/** "You're not sharing X": said where the fields would be, with a way to Privacy where it is decided. */
export function NotSharing({ title, text }: { title: string; text: string }) {
  const t = useText();
  return (
    <Banner status="info" title={title} description={text}
      endContent={<Button label={t('st.openPrivacy')} size="sm" variant="secondary" href="/settings/privacy" />} />
  );
}

/**
 * A confirmation: what happens, a button that says it, and a failure shown in place of the consequence, so the dialog
 * stays open for another try. Astryx keeps a closed dialog's content in the page, so this mounts only while it is open
 * (and leaving).
 */
export function Confirm({ isOpen, onClose, title, body, failure, actionLabel, run }: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  body: string;
  /** Said in place of `body` when `run` was refused. */
  failure: string;
  actionLabel: string;
  run: () => Promise<unknown>;
}) {
  const t = useText();
  const present = useUntilExited(isOpen, 240);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { if (isOpen) setFailed(false); }, [isOpen]);
  if (!present) return null;

  async function confirm() {
    setPending(true);
    setFailed(false);
    try {
      await run();
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog
      isOpen={isOpen}
      onOpenChange={(next) => { if (!next && !pending) onClose(); }}
      title={title}
      description={failed ? failure : body}
      cancelLabel={t('cancel')}
      actionLabel={actionLabel}
      isActionLoading={pending}
      onAction={() => void confirm()}
    />
  );
}
