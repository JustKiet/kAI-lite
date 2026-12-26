import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Globe } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { CalendarAccount, CalendarRecord } from '../platform/calendar';
import { ApiError, type Client } from '../platform/client';
import { useUntilExited } from '../shell/exit';
import { toast } from '../shell/toast';
import { COLOURS, colourOf, type Colour } from './colours';
import { useCalendarMutation } from './data';
import { displayZone, type Format } from './format';
import { ColourDot } from './parts';
import { useCalendarPrefs } from './state';
import { useText } from './text';
import { deviceZone, sameZone } from './time';

export type CalendarDialog =
  | { kind: 'new' }
  | { kind: 'zone' }
  | { kind: 'accounts' }
  | { kind: 'rename' | 'colour' | 'delete'; calendar: CalendarRecord };

/** How long Astryx takes to play a dialog's exit before it leaves the page. */
const EXIT_MS = 240;

interface DialogProps {
  client: Client;
  calendars: CalendarRecord[];
  accounts: CalendarAccount[];
  format: Format;
  onClose: () => void;
}

/** The dialogs the side panel opens: new, rename, colour and delete for a calendar, the time zone, and accounts. */
export function CalendarDialogs({ dialog, ...props }: DialogProps & { dialog: CalendarDialog | undefined }) {
  // Keep the last dialog while it animates out, and start fresh each time one opens. Astryx keeps a closed dialog's content
  // in the page, so a dialog exists only while it is open (and leaving).
  const last = useRef<CalendarDialog | undefined>(undefined);
  const session = useRef(0);
  const wasOpen = useRef(false);
  const present = useUntilExited(Boolean(dialog), EXIT_MS);
  if (dialog) last.current = dialog;
  if (dialog && !wasOpen.current) session.current += 1;
  wasOpen.current = Boolean(dialog);
  const shown = last.current;
  if (!shown || !present) return null;
  const open = Boolean(dialog);
  const key = `${shown.kind}#${session.current}`;
  switch (shown.kind) {
    case 'new': return <NewCalendar key={key} open={open} {...props} />;
    case 'rename': return <RenameCalendar key={key} open={open} calendar={shown.calendar} {...props} />;
    case 'colour': return <ColourCalendar key={key} open={open} calendar={shown.calendar} {...props} />;
    case 'delete': return <DeleteCalendar key={key} open={open} calendar={shown.calendar} {...props} />;
    case 'zone': return <ZoneDialog key={key} open={open} {...props} />;
    case 'accounts': return <AccountsDialog key={key} open={open} {...props} />;
  }
}

const failed = (error: unknown) => (error instanceof ApiError && error.status === 403 ? 'ev.error.forbidden' : 'cd.failed');

/** A form dialog: a title (and a line under it), the fields, and Cancel beside the confirming button. */
function FormDialog({ open, title, description, width = 440, pending, failure, onClose, actions, children }: {
  open: boolean;
  title: string;
  description?: string;
  width?: number;
  pending?: boolean;
  failure?: string | null;
  onClose: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  const leave = pending ? undefined : (next: boolean) => { if (!next) onClose(); };
  return (
    <Dialog isOpen={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }} purpose="form" width={width}>
      <Layout
        header={<DialogHeader title={title} subtitle={description} onOpenChange={leave} />}
        content={(
          <LayoutContent>
            <VStack gap={4}>
              {failure && <Banner status="error" title={failure} role="alert" />}
              {children}
            </VStack>
          </LayoutContent>
        )}
        footer={<LayoutFooter><HStack gap={2} hAlign="end">{actions}</HStack></LayoutFooter>}
      />
    </Dialog>
  );
}

/** Asks one question about something that cannot be undone. A refusal from the service shows in place of the question. */
function Confirm({ open, title, description, actionLabel, error, onConfirm, onClose }: {
  open: boolean;
  title: string;
  description: string;
  actionLabel: string;
  error: string;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useText();
  const present = useUntilExited(open, EXIT_MS);
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState(false);
  if (!present) return null;
  const confirm = () => {
    setPending(true);
    setRefused(false);
    void onConfirm().then(
      () => { setPending(false); onClose(); },
      () => { setPending(false); setRefused(true); },
    );
  };
  return (
    <AlertDialog
      isOpen={open}
      onOpenChange={(next) => { if (!next && !pending) { setRefused(false); onClose(); } }}
      title={title}
      description={refused ? error : description}
      cancelLabel={t('cancel')}
      actionLabel={actionLabel}
      isActionLoading={pending}
      onAction={confirm}
    />
  );
}

/** The calendar palette: four colours in a row, each a radio with its dot and name. */
function Colours({ value, onChange, label, isLabelHidden }: { value: Colour; onChange: (colour: Colour) => void; label: string; isLabelHidden?: boolean }) {
  const t = useText();
  return (
    <RadioList label={label} isLabelHidden={isLabelHidden} value={value} onChange={(next) => onChange(next as Colour)}>
      {COLOURS.map((colour) => (
        <RadioListItem
          key={colour}
          value={colour}
          label={<HStack gap={2} vAlign="center"><ColourDot colour={colour} size="sm" />{t(`cal.colour.${colour}`)}</HStack>}
        />
      ))}
    </RadioList>
  );
}

function NewCalendar({ client, open, calendars, accounts, format, onClose }: DialogProps & { open: boolean }) {
  const t = useText();
  const accountIds = useMemo(() => {
    const active = accounts.filter((account) => account.is_active);
    if (active.length) return active.map((account) => ({ value: account.id, label: account.account_email }));
    return [...new Set(calendars.map((calendar) => calendar.account_id))].map((id) => ({ value: id, label: id }));
  }, [accounts, calendars]);
  const [name, setName] = useState('');
  const [colour, setColour] = useState<Colour>('blue-2');
  const [account, setAccount] = useState(accountIds[0]?.value ?? '');
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const create = useCalendarMutation(() => client.createCalendar({ account_id: account, name: name.trim().normalize('NFC'), color: colour, timezone: format.timeZone }));

  function submit() {
    if (!name.trim()) { setMissing(true); return; }
    if (!account) { setFailure(t('cd.noAccount')); return; }
    setFailure(null);
    create.mutate(undefined, {
      onSuccess: () => { toast({ tone: 'success', title: t('cd.created') }); onClose(); },
      onError: (error) => setFailure(t(failed(error))),
    });
  }

  return (
    <FormDialog
      open={open}
      title={t('cd.new.title')}
      pending={create.isPending}
      failure={failure}
      onClose={onClose}
      actions={(
        <>
          <Button label={t('cancel')} variant="secondary" isDisabled={create.isPending} onClick={onClose} />
          <Button label={t('cd.new.action')} variant="primary" isLoading={create.isPending} isDisabled={create.isPending} onClick={submit} />
        </>
      )}
    >
      <TextInput
        hasAutoFocus
        label={t('cd.name')}
        value={name}
        onChange={(value) => { setName(value); setMissing(false); }}
        onEnter={submit}
        status={missing ? { type: 'error', message: t('cd.nameMissing') } : undefined}
      />
      <Colours value={colour} onChange={setColour} label={t('cd.colour')} />
      {accountIds.length > 1 && (
        <Selector label={t('cd.account')} options={accountIds} value={account} onChange={(next) => { if (next) setAccount(next); }} />
      )}
    </FormDialog>
  );
}

function RenameCalendar({ client, open, calendar, onClose }: DialogProps & { open: boolean; calendar: CalendarRecord }) {
  const t = useText();
  const [name, setName] = useState(calendar.name);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const rename = useCalendarMutation(() => client.updateCalendar(calendar.id, { name: name.trim().normalize('NFC') }));

  function submit() {
    if (!name.trim()) { setMissing(true); return; }
    if (name.trim() === calendar.name) { onClose(); return; }
    setFailure(null);
    rename.mutate(undefined, {
      onSuccess: onClose,
      onError: (error) => setFailure(t(failed(error))),
    });
  }

  return (
    <FormDialog
      open={open}
      title={t('cd.rename.title')}
      pending={rename.isPending}
      failure={failure}
      onClose={onClose}
      actions={(
        <>
          <Button label={t('cancel')} variant="secondary" isDisabled={rename.isPending} onClick={onClose} />
          <Button label={t('save')} variant="primary" isLoading={rename.isPending} isDisabled={rename.isPending} onClick={submit} />
        </>
      )}
    >
      <TextInput
        hasAutoFocus
        label={t('cd.name')}
        value={name}
        onChange={(value) => { setName(value); setMissing(false); }}
        onEnter={submit}
        status={missing ? { type: 'error', message: t('cd.nameMissing') } : undefined}
      />
    </FormDialog>
  );
}

function ColourCalendar({ client, open, calendar, onClose }: DialogProps & { open: boolean; calendar: CalendarRecord }) {
  const t = useText();
  const [colour, setColour] = useState<Colour>(colourOf(calendar.color));
  const [failure, setFailure] = useState<string | null>(null);
  const update = useCalendarMutation(() => client.updateCalendar(calendar.id, { color: colour }));

  function submit() {
    setFailure(null);
    update.mutate(undefined, {
      onSuccess: onClose,
      onError: (error) => setFailure(t(failed(error))),
    });
  }

  return (
    <FormDialog
      open={open}
      title={t('cd.colour.title')}
      description={t('cd.colour.body', { name: calendar.name })}
      pending={update.isPending}
      failure={failure}
      onClose={onClose}
      actions={(
        <>
          <Button label={t('cancel')} variant="secondary" isDisabled={update.isPending} onClick={onClose} />
          <Button label={t('save')} variant="primary" isLoading={update.isPending} isDisabled={update.isPending} onClick={submit} />
        </>
      )}
    >
      <Colours value={colour} onChange={setColour} label={t('cd.colour')} isLabelHidden />
    </FormDialog>
  );
}

function DeleteCalendar({ client, open, calendar, onClose }: DialogProps & { open: boolean; calendar: CalendarRecord }) {
  const t = useText();
  const remove = useCalendarMutation(() => client.deleteCalendar(calendar.id));
  return (
    <Confirm
      open={open}
      title={t('cd.delete.title', { name: calendar.name })}
      description={t(calendar.is_primary ? 'cd.delete.primary' : 'cd.delete.body')}
      actionLabel={t('cd.delete.action')}
      error={t('cd.failed')}
      onClose={onClose}
      onConfirm={() => remove.mutateAsync().then(() => { toast({ tone: 'success', title: t('cd.deleted') }); })}
    />
  );
}

/** Time zones the browser knows, plus the ones in use (Intl does not always list "UTC" or a device alias). */
function zoneOptions(current: string, device: string) {
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const all = [...new Set([...known, current, device, 'UTC'])].sort((a, b) => a.localeCompare(b));
  return all.map((zone) => ({ value: zone, label: displayZone(zone).replace(/_/g, ' ') }));
}

function ZoneDialog({ open, format, onClose }: DialogProps & { open: boolean }) {
  const t = useText();
  const device = useMemo(deviceZone, []);
  const setTimeZone = useCalendarPrefs((state) => state.setTimeZone);
  const [zone, setZone] = useState(format.timeZone);
  const options = useMemo(() => zoneOptions(format.timeZone, device), [format.timeZone, device]);

  function save(next: string) {
    setTimeZone(sameZone(next, device) ? null : next);
    toast({ tone: 'success', title: t('cd.zone.saved', { zone: displayZone(next) }) });
    onClose();
  }

  return (
    <FormDialog
      open={open}
      title={t('cd.zone.title')}
      description={t('cd.zone.body')}
      onClose={onClose}
      actions={(
        <>
          <Button label={t('cancel')} variant="secondary" onClick={onClose} />
          <Button label={t('save')} variant="primary" onClick={() => save(zone)} />
        </>
      )}
    >
      <Selector
        label={t('cd.zone.select')}
        startIcon={<Icon icon={Globe} />}
        hasSearch
        options={options}
        value={zone}
        onChange={(next) => { if (next) setZone(next); }}
      />
      {!sameZone(zone, device) && (
        <HStack>
          <Button label={t('cd.zone.device', { zone: displayZone(device) })} variant="ghost" size="sm" onClick={() => setZone(device)} />
        </HStack>
      )}
    </FormDialog>
  );
}

function AccountsDialog({ client, open, accounts, calendars, onClose }: DialogProps & { open: boolean }) {
  const t = useText();
  const [target, setTarget] = useState<CalendarAccount>();
  // The question keeps naming the account while it leaves.
  const named = useRef<CalendarAccount>(undefined);
  if (target) named.current = target;
  const disconnect = useCalendarMutation((id: string) => client.deleteCalendarAccount(id));
  const count = (account: CalendarAccount) => calendars.filter((calendar) => calendar.account_id === account.id).length;
  return (
    <>
      <Dialog isOpen={open} onOpenChange={(next) => { if (!next) onClose(); }} purpose="info" width={480}>
        <Layout
          header={<DialogHeader title={t('ca.title')} subtitle={t('ca.body')} onOpenChange={(next) => { if (!next) onClose(); }} />}
          content={(
            <LayoutContent>
              <VStack gap={4}>
                {accounts.length === 0 ? (
                  <Text color="secondary">{t('ca.none')}</Text>
                ) : (
                  <List>
                    {accounts.map((account) => (
                      <ListItem
                        key={account.id}
                        itemKey={account.id}
                        label={account.account_email}
                        description={`${account.provider === 'local' ? t('ca.provider.local') : account.provider} · ${count(account)}`}
                        endContent={(
                          <Button label={t('ca.disconnectLabel', { email: account.account_email })} variant="secondary" size="sm" onClick={() => setTarget(account)}>
                            {t('ca.disconnect')}
                          </Button>
                        )}
                      />
                    ))}
                  </List>
                )}
                <Text type="supporting" color="secondary">{t('ca.connectNote')}</Text>
              </VStack>
            </LayoutContent>
          )}
          footer={<LayoutFooter><HStack hAlign="end"><Button label={t('close')} variant="primary" onClick={onClose} /></HStack></LayoutFooter>}
        />
      </Dialog>
      <Confirm
        open={Boolean(target)}
        title={t('ca.disconnectTitle', { email: named.current?.account_email ?? '' })}
        description={t('ca.disconnectBody')}
        actionLabel={t('ca.disconnect')}
        error={t('ca.failed')}
        onClose={() => setTarget(undefined)}
        onConfirm={() => disconnect.mutateAsync(target!.id).then(() => { toast({ tone: 'success', title: t('ca.disconnected') }); })}
      />
    </>
  );
}
