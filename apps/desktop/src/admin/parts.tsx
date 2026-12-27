import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { useHotkeys, useMediaQuery } from '@astryxdesign/core/hooks';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useUntilExited } from '../shell/exit';
import { useText } from '../workspace/text';
import { useAdmin } from './context';
import { adminKey } from './data';
import { personName } from './model';
import { usePageEntrance } from '../shell/entrance';

/** The id the open tab's panel carries, so each tab in the tab row can point at it. */
export const panelId = 'admin-panel';

/** A dialog or a confirmation is open: a shortcut such as Ctrl+S stays quiet under it. */
export const dialogOpen = () => document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]') !== null;

/**
 * What the open tab shows: the scrolling panel the tab row controls, and a docked bar under it when the tab has one (the
 * Settings tab's unsaved changes). `label` names the panel for screen readers.
 */
export function Panel({ label, footer, children }: { label: string; footer?: ReactNode; children: ReactNode }) {
  const entrance = usePageEntrance<HTMLDivElement>();
  return (
    <Layout
      ref={entrance}
      height="fill"
      content={<LayoutContent id={panelId} role="tabpanel" aria-label={label} padding={6}>{children}</LayoutContent>}
      footer={footer}
    />
  );
}

/** A person as the boards draw them: an avatar, the name over the email, and a quiet "You" on your own row. */
export function Person({ person, you, quiet }: {
  person: { full_name?: string | null; username?: string | null; email?: string | null; user_id: string };
  you?: boolean;
  /** A removed account reads quieter than the people who are still here. */
  quiet?: boolean;
}) {
  const t = useText();
  const name = personName(person);
  return (
    <HStack gap={2} vAlign="center">
      <Avatar name={name} size="md" tooltip={false} aria-hidden="true" />
      <VStack gap={1}>
        <HStack gap={2} vAlign="center">
          <Text weight="medium" color={quiet ? 'secondary' : 'primary'} maxLines={1}>{name}</Text>
          {you && <Text type="supporting" color="secondary">{t('ad.you')}</Text>}
        </HStack>
        {person.email && <Text type="supporting" color="secondary" maxLines={1}>{person.email}</Text>}
      </VStack>
    </HStack>
  );
}

/**
 * The thing a confirmation dialog is about. It stays set while the dialog fades out, so the text does not change as it
 * closes.
 */
export function useTarget<T>() {
  const [target, setTarget] = useState<T>();
  const [open, setOpen] = useState(false);
  return { target, open, show: (value: T) => { setTarget(value); setOpen(true); }, hide: () => setOpen(false) };
}

/**
 * A confirmation that names what it is about, says what follows and repeats the verb on its button. `onConfirm` runs the
 * change: when it succeeds the dialog closes; when it throws, `error` takes the place of the consequence and the dialog
 * stays. Astryx keeps a closed dialog's content in the page, so this one is mounted only while it is open (and leaving).
 */
export function Confirm({ isOpen, onClose, title, description, confirmLabel, error, danger = true, onConfirm }: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  description: string;
  confirmLabel: string;
  error: string;
  /** False for a change that can be undone by making it again: a role, reactivating someone. */
  danger?: boolean;
  onConfirm: () => Promise<void>;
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
      await onConfirm();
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
      description={failed ? error : description}
      cancelLabel={t('cancel')}
      actionLabel={confirmLabel}
      actionVariant={danger ? 'destructive' : 'primary'}
      isActionLoading={pending}
      onAction={() => void confirm()}
    />
  );
}

/**
 * What a tab is for, in a sentence, with the tab's main actions at the end. In a narrow window the pane is too small for
 * both side by side, so the actions go under the sentence.
 */
export function Intro({ text, children }: { text: ReactNode; children?: ReactNode }) {
  const wide = useMediaQuery('(min-width: 1100px)', true);
  if (!wide) {
    return (
      <VStack gap={3} hAlign="start">
        <Text color="secondary">{text}</Text>
        {children != null && <HStack gap={2} vAlign="center" wrap="wrap">{children}</HStack>}
      </VStack>
    );
  }
  return (
    <HStack gap={4} vAlign="start">
      <StackItem size="fill"><Text color="secondary">{text}</Text></StackItem>
      {children != null && <StackItem size="static"><HStack gap={2} vAlign="center">{children}</HStack></StackItem>}
    </HStack>
  );
}

/** A section's title with its controls (a filter, a search box) at the end. */
export function SectionHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
      <Heading level={2}>{title}</Heading>
      {children != null && <HStack gap={2} vAlign="center" wrap="wrap">{children}</HStack>}
    </HStack>
  );
}

/** The All / Processing / Failed switch beside a list: a radio group, each choice with how many it holds. */
export function Filter<T extends string>({ label, value, onChange, items }: {
  label: string; value: T; onChange: (value: T) => void; items: { id: T; label: string; count?: number }[];
}) {
  const t = useText();
  return (
    <SegmentedControl label={label} value={value} onChange={(next) => onChange(next as T)}>
      {items.map((item) => (
        <SegmentedControlItem key={item.id} value={item.id}
          label={item.count != null ? t('ad.filter.count', { label: item.label, count: item.count }) : item.label} />
      ))}
    </SegmentedControl>
  );
}

/** Whether any of `values` holds what was typed in a search box: ignoring case, and true for an empty search. */
export const includes = (query: string, ...values: (string | null | undefined)[]) => {
  const needle = query.trim().toLocaleLowerCase();
  return !needle || values.some((value) => value?.toLocaleLowerCase().includes(needle));
};

/** The search box above a long list. */
export function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <TextInput type="search" label={label} isLabelHidden placeholder={label} startIcon={<Icon icon={Search} />} hasClear
      width={264} value={value} onChange={onChange} />
  );
}

export interface MenuOption { id: string; label: string; description?: string }

/**
 * A choice that opens a list. In a table cell it is the value with a chevron, so the chevron appears only where the value
 * can change; in a toolbar (`toolbar`) it is a secondary button. The list explains each choice, and the control shows only
 * the name of the one chosen. In a cell the name wraps rather than ending in an ellipsis: "Organization admin" must be
 * readable in a narrow column, and a longer name in another language too.
 */
export function OptionMenu({ value, options, onChange, label, isDisabled, toolbar, width }: {
  value: string; options: MenuOption[]; onChange: (id: string) => void; label: string; isDisabled?: boolean; toolbar?: boolean; width?: number;
}) {
  return (
    <Selector label={label} isLabelHidden variant={toolbar ? 'secondary' : 'ghost'} size={toolbar ? undefined : 'sm'} width={width} isDisabled={isDisabled}
      value={value} onChange={(next) => { if (next !== value) onChange(next); }}
      renderValue={toolbar ? undefined : (option) => <Text weight="medium">{option.label}</Text>}
      options={options.map((option) => ({ value: option.id, label: option.label, description: option.description }))} />
  );
}

/** A quiet text button in a row's last cell: Delete…, Remove…, Edit. The verb says what it does; `name` says to whom. */
export function RowAction({ name, children, href, isDisabled, onClick }: {
  /** The accessible name, which carries the person or thing: "Remove Bao Le". */
  name: string; children: ReactNode; href?: string; isDisabled?: boolean; onClick?: () => void;
}) {
  return <Button label={name} variant="ghost" size="sm" href={href} isDisabled={isDisabled} onClick={onClick}>{children}</Button>;
}

/** A state in a table cell: a colored dot and its name. The dot is decorative; the words carry the meaning. */
export function StatusText({ variant, label }: { variant: 'success' | 'warning' | 'error' | 'accent' | 'neutral'; label: string }) {
  return (
    <HStack gap={2} vAlign="center">
      <HStack aria-hidden="true" vAlign="center"><StatusDot variant={variant} label={label} /></HStack>
      <Text>{label}</Text>
    </HStack>
  );
}

/** An empty table cell. */
export const Dash = () => <Text color="secondary" role="img" aria-label="—">—</Text>;

/**
 * The bar docked under a tab that has unsaved changes: how many and what, Discard and Save (Ctrl+S). It is a footer of the
 * tab's panel, so it never covers the form. It is not rendered while there is nothing to save.
 */
export function SaveBar({ count, what, saving, onDiscard, onSave }: {
  count: number; what: string; saving: boolean; onDiscard: () => void; onSave: () => void;
}) {
  const t = useText();
  useHotkeys([{ keys: 'mod+s', allowInInputs: true, onPress: () => { if (!dialogOpen() && !saving) onSave(); } }]);
  return (
    <LayoutFooter hasDivider>
      <HStack gap={3} vAlign="center" wrap="wrap" role="group" aria-label={t('ad.unsaved.label')}>
        <StackItem size="fill">
          <HStack gap={2} vAlign="center">
            <Text role="status" weight="medium">{t('ad.unsaved', { count })}</Text>
            <Text type="supporting" color="secondary" maxLines={1}>— {what}</Text>
          </HStack>
        </StackItem>
        <StackItem size="static">
          <HStack gap={2} vAlign="center">
            <Button label={t('ad.discard')} variant="ghost" size="sm" isDisabled={saving} onClick={onDiscard} />
            <Button label={t('save')} variant="primary" size="sm" isLoading={saving} endContent={<Kbd keys="mod+s" />} onClick={onSave} />
          </HStack>
        </StackItem>
      </HStack>
    </LayoutFooter>
  );
}

/**
 * The roles on this window are older than the server's: an administrator changed them while the app was open. Syncing
 * the session brings them up to date, and Admin then shows what the person can still do.
 */
export function ForbiddenBanner() {
  const t = useText();
  const { client } = useAdmin();
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    try {
      await client.refreshAccess();
      await cache.invalidateQueries({ queryKey: adminKey });
    } catch { /* A removed or expired session returns to the sign-in gate on its own. */ } finally { setBusy(false); }
  }
  return (
    <Banner status="warning" title={t('ad.err.forbidden.title')} description={t('ad.err.forbidden.text')}
      endContent={<Button label={t('ad.checkAccess')} size="sm" variant="secondary" isLoading={busy} onClick={() => void check()} />} />
  );
}
