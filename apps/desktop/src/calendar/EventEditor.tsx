import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { MapPin, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CalendarRecord, EventRecord } from '../platform/calendar';
import { ApiError, type Client } from '../platform/client';
import { useUntilExited } from '../shell/exit';
import { toast } from '../shell/toast';
import { Attendees, type Person } from './Attendees';
import { COLOURS, colourOf } from './colours';
import { useCalendarMutation, useEventRecord } from './data';
import { DateTimeField } from './DateTimeField';
import {
  checkDraft, deleteCall, draftFor, draftRule, editingKey, eventZone, moveStart, ruleDay, saveCall, scopeChoices, seriesWideChange,
  type ColourChoice, type DraftProblem, type Editing, type EventDraft, type Scope,
} from './draft';
import { displayZone, type Format } from './format';
import { ColourDot } from './parts';
import { RepeatEditor } from './RepeatEditor';
import { recurrenceOf } from './recurrence';
import { useText } from './text';
import { dayOf, instantOfIso } from './time';

export type { Editing } from './draft';

type Stage = 'form' | 'scope' | 'delete';

/** How long Astryx takes to play a dialog's exit before the editor leaves the page. */
const EXIT_MS = 240;

interface EditorProps {
  client: Client;
  calendars: CalendarRecord[];
  format: Format;
  zone: string;
  onClose: () => void;
}

/** The event dialog: create, edit (with a second step for a series) and delete. Opens when `editing` is set. */
export function EventEditor({ editing, ...props }: EditorProps & { editing: Editing | undefined }) {
  // Keep the last event while the dialog animates out, and start fresh each time it opens. Astryx keeps a closed dialog's
  // content in the page, so the editor exists only while it is open (and leaving).
  const last = useRef<Editing | undefined>(undefined);
  const session = useRef(0);
  const wasOpen = useRef(false);
  const present = useUntilExited(Boolean(editing), EXIT_MS);
  if (editing) last.current = editing;
  if (editing && !wasOpen.current) session.current += 1;
  wasOpen.current = Boolean(editing);
  if (!last.current || !present) return null;
  return <EditorDialog key={`${editingKey(last.current)}#${session.current}`} editing={last.current} open={Boolean(editing)} {...props} />;
}

const errorKey = (error: unknown) => {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 400 || status === 422) return 'ev.error.invalid';
  if (status === 403) return 'ev.error.forbidden';
  if (status === 404) return 'ev.error.gone';
  if (status === 409) return 'ev.error.conflict';
  return 'ev.error.generic';
};

const peopleOf = (record: EventRecord | null | undefined): Person[] =>
  (record?.attendees ?? []).map((attendee) => ({ key: attendee.id, id: attendee.id, email: attendee.email, name: attendee.display_name }));

function EditorDialog({ client, editing, open, calendars, format, zone, onClose }: EditorProps & { editing: Editing; open: boolean }) {
  const t = useText();
  const occurrence = editing.mode === 'edit' ? editing.occurrence : null;
  const recurring = Boolean(occurrence?.is_recurring);
  const ruleZone = eventZone(occurrence, zone);
  // The stored event: the series master, or the event itself. It has the repeat rule and the attendees.
  const storedId = occurrence ? occurrence.recurrence_master_id ?? occurrence.event_id : undefined;
  const record = useEventRecord(client, storedId);
  const master = record.data ?? null;

  const [original, setOriginal] = useState<EventDraft>(() => draftFor(editing, calendars, zone));
  const [draft, setDraft] = useState<EventDraft>(original);
  const [touchedRepeat, setTouchedRepeat] = useState(false);
  const [stage, setStage] = useState<Stage>('form');
  const [scope, setScope] = useState<Scope>('this');
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [originalPeople, setOriginalPeople] = useState<Person[]>([]);

  // The repeat rule and the attendees come with the stored event; take them in once, unless already edited.
  const loaded = useRef(false);
  useEffect(() => {
    if (!master || loaded.current) return;
    loaded.current = true;
    const recurrence = recurrenceOf(master.recurrence_rule, ruleZone);
    setOriginal((current) => ({ ...current, recurrence }));
    if (!touchedRepeat) setDraft((current) => ({ ...current, recurrence }));
    setPeople(peopleOf(master));
    setOriginalPeople(peopleOf(master));
  }, [master]); // eslint-disable-line react-hooks/exhaustive-deps

  const awaiting = Boolean(occurrence) && record.isPending;
  const detailsFailed = Boolean(occurrence) && record.isError;
  const set = (patch: Partial<EventDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const ruleNow = draftRule(draft, zone, ruleZone);
  const ruleThen = draftRule(original, zone, ruleZone);
  const repeatTouched = ruleNow !== undefined && ruleThen !== undefined && ruleNow !== ruleThen;
  const attendeesChanged = people.some((person) => !person.id) || originalPeople.some((person) => !people.some((now) => now.id === person.id));
  const choices = scopeChoices({
    repeatTouched,
    wholeSeries: seriesWideChange(draft, original) || attendeesChanged,
    endsRepeat: repeatTouched && ruleNow === null,
  });

  const save = useCalendarMutation(async (chosen: Scope) => {
    const call = saveCall({ draft, original, timeZone: zone, occurrence, master, repeatTouched, scope: chosen });
    switch (call.kind) {
      case 'create':
        await client.createEvent({ ...call.body, attendees: people.map((person) => ({ email: person.email, ...(person.name ? { display_name: person.name } : {}) })) });
        return;
      case 'update': await client.updateEvent(call.id, call.body); break;
      case 'modifyInstance': await client.modifyEventInstance(call.masterId, call.originalStart, call.changes); break;
      case 'split': await client.splitEventSeries(call.masterId, call.splitAt, call.changes); break;
    }
    if (!storedId) return;
    // People belong to the stored event (the whole series for a repeating one).
    for (const person of originalPeople) {
      if (person.id && !people.some((now) => now.id === person.id)) await client.removeEventAttendee(storedId, person.id);
    }
    const added = people.filter((person) => !person.id);
    if (added.length) await client.addEventAttendees(storedId, added.map((person) => ({ email: person.email, ...(person.name ? { display_name: person.name } : {}) })));
  });

  const remove = useCalendarMutation(async (chosen: Scope) => {
    if (!occurrence) return;
    const call = deleteCall(occurrence, chosen);
    if (call.kind === 'delete') await client.deleteEvent(call.id);
    else if (call.kind === 'cancelInstance') await client.cancelEventInstance(call.masterId, call.originalStart);
    else await client.deleteEventFollowing(call.masterId, call.splitAt);
  });

  const pending = save.isPending || remove.isPending;

  function submit() {
    const found = checkDraft(draft, zone);
    setProblem(found);
    if (found) return;
    setFailure(null);
    if (recurring) {
      setScope(choices.initial);
      setStage('scope');
    } else run('all');
  }

  function run(chosen: Scope) {
    setFailure(null);
    save.mutate(chosen, {
      onSuccess: () => { toast({ tone: 'success', title: t('ev.saved') }); onClose(); },
      onError: (error) => setFailure(t(errorKey(error))),
    });
  }

  function confirmDelete() {
    setFailure(null);
    remove.mutate(recurring ? scope : 'all', {
      onSuccess: () => { toast({ tone: 'success', title: t('ev.deleted') }); onClose(); },
      onError: () => setFailure(t('ev.deleteFailed')),
    });
  }

  const calendar = calendars.find((item) => item.id === draft.calendarId);
  const calendarOptions = calendars.map((item) => ({ value: item.id, label: item.name, icon: <ColourDot colour={colourOf(item.color)} size="sm" /> }));
  const colourOptions = [
    { value: 'calendar', label: t('ev.calendarColour'), icon: <ColourDot colour={colourOf(calendar?.color)} size="sm" /> },
    ...COLOURS.map((colour) => ({ value: colour as string, label: t(`cal.colour.${colour}`), icon: <ColourDot colour={colour} size="sm" /> })),
  ];
  const repeatDay = ruleDay(draft, zone, ruleZone);
  const startInstant = occurrence ? instantOfIso(occurrence.start_time) : 0;
  const when = occurrence ? `${format.dayLong(dayOfStart(startInstant, format))}, ${format.time(startInstant)}` : '';
  const title = draft.title.trim() || occurrence?.title.trim() || '';
  const granularity = draft.allDay ? 'day' : 'minute';
  const startMessage = problem === 'times' && !draft.start ? t('ev.timesMissing') : undefined;
  const endMessage = problem === 'order'
    ? t(draft.allDay ? 'ev.lastBeforeFirst' : 'ev.endBeforeStart')
    : problem === 'times' && !draft.end ? t('ev.timesMissing') : undefined;
  const offset = format.zoneOffset(zone);

  const reason = (blocked: keyof typeof choices.blocked) => {
    const why = choices.blocked[blocked];
    return why ? t(`ev.blocked.${why}`) : null;
  };

  // A single event is deleted after one question over the editor, which stays as it was; a series needs the choice of
  // which events, so that step is the editor's own.
  const askingDelete = stage === 'delete' && !recurring;
  const showForm = stage === 'form' || askingDelete;
  const heading = stage === 'scope'
    ? t('ev.scope.title')
    : stage === 'delete' && recurring
      ? t('ev.deleteTitle', { title })
      : t(occurrence ? 'ev.edit' : 'ev.new');
  const description = showForm && recurring
    ? t('ev.occurrence', { when })
    : stage === 'delete' && recurring
      ? t('ev.deleteRepeats')
      : undefined;
  const alertPresent = useUntilExited(askingDelete, EXIT_MS);
  const leaveDelete = () => { if (!remove.isPending) { setFailure(null); setStage('form'); } };

  const form = (
    <VStack gap={4}>
      <TextInput
        label={t('ev.title')}
        hasAutoFocus
        value={draft.title}
        onChange={(value) => set({ title: value })}
        onEnter={submit}
        status={problem === 'title' ? { type: 'error', message: t('ev.titleMissing') } : undefined}
      />
      <DateTimeField
        label={t('ev.starts')}
        granularity={granularity}
        value={draft.start}
        error={startMessage}
        onChange={(start) => setDraft((current) => moveStart(current, start, zone))}
      />
      <DateTimeField
        label={t('ev.ends')}
        granularity={granularity}
        value={draft.end}
        error={endMessage}
        onChange={(end) => set({ end })}
      />
      <HStack gap={3} vAlign="center" wrap="wrap" hAlign="between">
        <CheckboxInput label={t('cal.allDay')} value={draft.allDay} onChange={(allDay) => set({ allDay })} />
        <Text type="supporting" color="secondary">{t('ev.zoneNote', { offset, zone: displayZone(zone) })}</Text>
      </HStack>
      {detailsFailed ? (
        <Banner
          status="warning"
          title={t('ev.detailsFailed')}
          endContent={<Button label={t('retry')} size="sm" variant="secondary" onClick={() => void record.refetch()} />}
        />
      ) : awaiting && recurring ? (
        <Skeleton height={64} />
      ) : repeatDay ? (
        <RepeatEditor
          value={draft.recurrence}
          start={repeatDay}
          locale={format.locale}
          onChange={(recurrence) => { setTouchedRepeat(true); set({ recurrence }); }}
        />
      ) : null}
      <TextInput
        label={t('ev.location')}
        startIcon={<Icon icon={MapPin} />}
        value={draft.location}
        onChange={(location) => set({ location })}
        onEnter={submit}
      />
      <HStack gap={3} vAlign="start">
        <StackItem size="fill">
          <Selector
            label={t('ev.colour')}
            options={colourOptions}
            value={draft.colour}
            onChange={(colour) => { if (colour) set({ colour: colour as ColourChoice }); }}
          />
        </StackItem>
        <StackItem size="fill">
          <Selector
            label={t('ev.calendar')}
            options={calendarOptions}
            value={calendar ? draft.calendarId : undefined}
            isDisabled={Boolean(occurrence)}
            disabledMessage={occurrence ? t('ev.calendarFixed') : undefined}
            onChange={(calendarId) => { if (calendarId) set({ calendarId }); }}
          />
        </StackItem>
      </HStack>
      <Attendees
        people={people}
        disabled={Boolean(occurrence) && (awaiting || detailsFailed)}
        onAdd={(email) => setPeople((current) => (current.some((person) => person.email.toLowerCase() === email.toLowerCase())
          ? current
          : [...current, { key: `new-${email}`, email, name: null }]))}
        onRemove={(person) => setPeople((current) => current.filter((item) => item.key !== person.key))}
      />
    </VStack>
  );

  const scopes = (
    <RadioList label={t('ev.scope.label')} isLabelHidden value={scope} onChange={(value) => setScope(value as Scope)} isDisabled={pending}>
      {(['this', 'following', 'all'] as const).map((choice) => {
        const why = reason(choice);
        return (
          <RadioListItem key={choice} value={choice} label={t(`ev.scope.${choice}`)} description={why ?? undefined} isDisabled={Boolean(why)} />
        );
      })}
    </RadioList>
  );

  const deletes = (
    <RadioList label={t('ev.scope.label')} isLabelHidden value={scope} onChange={(value) => setScope(value as Scope)} isDisabled={pending}>
      <RadioListItem value="this" label={t('ev.deleteThis', { date: format.dayShort(dayOfStart(startInstant, format)) })} />
      <RadioListItem value="following" label={t('ev.scope.following')} />
      <RadioListItem value="all" label={t('ev.scope.all')} />
    </RadioList>
  );

  const leave = pending ? undefined : (next: boolean) => { if (!next) onClose(); };
  return (
    <>
      <Dialog isOpen={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }} purpose="form" width={showForm ? 560 : 440} maxHeight="90dvh">
        <Layout
          header={<DialogHeader title={heading} subtitle={description} onOpenChange={leave} />}
          content={(
            <LayoutContent>
              <VStack gap={4}>
                {failure && !askingDelete && <Banner status="error" title={failure} role="alert" />}
                {showForm && form}
                {stage === 'scope' && scopes}
                {stage === 'delete' && recurring && deletes}
              </VStack>
            </LayoutContent>
          )}
          footer={(
            <LayoutFooter>
              {showForm && (
                <HStack gap={2} vAlign="center">
                  {occurrence && (
                    <Button
                      label={t('ev.delete')}
                      variant="secondary"
                      icon={<Icon icon={Trash2} color="error" />}
                      isDisabled={pending}
                      onClick={() => { setFailure(null); setScope('this'); setStage('delete'); }}
                    />
                  )}
                  <StackItem size="fill" />
                  <Button label={t('cancel')} variant="secondary" isDisabled={pending} onClick={onClose} />
                  <Button label={t('save')} variant="primary" isLoading={save.isPending} isDisabled={pending} onClick={submit} />
                </HStack>
              )}
              {stage === 'scope' && (
                <HStack gap={2} vAlign="center">
                  <Button label={t('ev.back')} variant="ghost" isDisabled={pending} onClick={() => { setFailure(null); setStage('form'); }} />
                  <StackItem size="fill" />
                  <Button label={t('save')} variant="primary" isLoading={save.isPending} isDisabled={pending} onClick={() => run(scope)} />
                </HStack>
              )}
              {stage === 'delete' && recurring && (
                <HStack gap={2} hAlign="end">
                  <Button label={t('cancel')} variant="secondary" isDisabled={pending} onClick={() => { setFailure(null); setStage('form'); }} />
                  <Button label={t('ev.deleteConfirm')} variant="destructive" isLoading={remove.isPending} isDisabled={pending} onClick={confirmDelete} />
                </HStack>
              )}
            </LayoutFooter>
          )}
        />
      </Dialog>
      {alertPresent && (
        <AlertDialog
          isOpen={askingDelete}
          onOpenChange={(next) => { if (!next) leaveDelete(); }}
          title={t('ev.deleteTitle', { title })}
          description={failure ?? t('ev.deleteBody')}
          cancelLabel={t('cancel')}
          actionLabel={t('ev.deleteConfirm')}
          isActionLoading={remove.isPending}
          onAction={confirmDelete}
        />
      )}
    </>
  );
}

const dayOfStart = (instant: number, format: Format) => dayOf(instant, format.timeZone);
