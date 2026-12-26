import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { createFormat, displayZone } from '../calendar/format';
import { sameZone } from '../calendar/time';
import type { Client } from '../platform/client';
import type { AccountSettings, HourCycle, PlaceFields as PlacePatch, Preferences } from '../platform/identity';
import { toast } from '../shell/toast';
import { DEFAULT_HOUR_CYCLE, DEFAULT_WEEK_START, useAccount } from './account';
import { useAccountSettingsSync, useUpdateAccountSettings, useUpdatePlace, usePreferences } from './data';
import {
  deviceTimeZone, granted, languageOf, offsetLabel, placeInvalid, placeOf, toNull, validZone,
  WEEK_STARTS, weekdayName, zoneLabel, zoneNames, type Place,
} from './logic';
import { Block, NotSharing, PageFailed, PageSkeleton, SaveBar, SaveStatus, SettingsPage, StatusLabel, useSaveShortcut } from './parts';
import { PlaceFields } from './PlaceFields';
import { useListText, useText } from './text';

const DEVICE = 'device';

/** Settings › Time & location. */
export function TimeLocation({ client }: { client: Client }) {
  const t = useText();
  const prefs = usePreferences(client);
  if (prefs.isPending) return <PageSkeleton title={t('st.time')} />;
  if (prefs.isError) return <PageFailed title={t('st.time')} retry={() => void prefs.refetch()} />;
  return <TimeLocationForm client={client} prefs={prefs.data} />;
}

/** The time now, refreshed every 30 seconds. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/**
 * Language, clock and week start belong to the account. They save as they change and apply everywhere at once, with
 * "Saving…" and "Saved" at the end of the block that changed.
 */
function useAutoSettings(client: Client) {
  const t = useText();
  const settings = useAccount((state) => state.settings);
  const update = useUpdateAccountSettings(client);
  useAccountSettingsSync(client, update.isPending);
  const [saved, setSaved] = useState(false);
  const [section, setSection] = useState<'dates' | 'language'>('dates');
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(id);
  }, [saved]);

  const change = (target: 'dates' | 'language', changes: Partial<AccountSettings>) => {
    setSaved(false);
    setSection(target);
    update.mutate(changes, {
      onSuccess: () => setSaved(true),
      onError: () => toast({ tone: 'danger', title: t('st.saveFailed') }),
    });
  };
  const stateFor = (target: 'dates' | 'language') => (section !== target ? 'idle' : update.isPending ? 'saving' : saved ? 'saved' : 'idle');
  return { settings, change, stateFor };
}

function TimeLocationForm({ client, prefs }: { client: Client; prefs: Preferences }) {
  const t = useText();
  const list = useListText();
  const now = useNow();
  const update = useUpdatePlace(client);
  const auto = useAutoSettings(client);
  const shares = granted(prefs.consent_categories);
  const hourCycle: HourCycle = auto.settings?.hour_cycle ?? DEFAULT_HOUR_CYCLE;

  const device = deviceTimeZone();
  const savedZone = prefs.timezone ?? '';
  const savedPlace = placeOf(prefs);
  const [zoneDraft, setZoneDraft] = useState<string | null>(null);
  const [placeDraft, setPlaceDraft] = useState<Place | null>(null);
  const [failed, setFailed] = useState(false);
  // With no zone stored the picker says so and offers the device's zone, so the page never shows a zone the assistant does not have.
  const zone = displayZone(zoneDraft ?? savedZone);
  const place = placeDraft ?? savedPlace;

  const zoneChanged = shares.timezone && zoneDraft !== null && !(savedZone && sameZone(zoneDraft, savedZone));
  const placeFields = (['country', 'region', 'city'] as const).filter((field) => shares.location && placeDraft !== null
    && toNull(placeDraft[field]) !== toNull(savedPlace[field]));
  const changes = (zoneChanged ? 1 : 0) + placeFields.length;
  const invalid = placeInvalid(place.region) || placeInvalid(place.city);

  const patch: PlacePatch = {
    ...(zoneChanged ? { timezone: zone } : {}),
    ...Object.fromEntries(placeFields.map((field) => [field, toNull(place[field])])),
  };
  const reason = t('st.bar.changed', {
    fields: list([...(zoneChanged ? [t('st.change.zone')] : []), ...placeFields.map((field) => t(`st.change.${field}`))]),
  });

  function pickZone(next: string) { setFailed(false); setZoneDraft(next); }
  function editPlace(next: Place) { setFailed(false); setPlaceDraft(next); }
  function discard() { setFailed(false); setZoneDraft(null); setPlaceDraft(null); }

  function submit() {
    if (!changes || invalid || update.isPending) return;
    setFailed(false);
    update.mutate(patch, {
      onSuccess: () => { discard(); toast({ tone: 'success', title: t('st.time.saved') }); },
      onError: () => setFailed(true),
    });
  }
  useSaveShortcut(submit);

  const status = (on: boolean) => <StatusLabel variant={on ? 'success' : 'neutral'} label={t(on ? 'st.shared' : 'st.notShared')} />;

  return (
    <SettingsPage title={t('st.time')} text={t('st.time.text')}
      bar={changes ? (
        <SaveBar count={changes} reason={reason} isValid={!invalid} isSaving={update.isPending} failure={failed ? t('st.saveFailed') : undefined}
          onDiscard={discard} onSave={submit} />
      ) : undefined}>
      <Block first title={t('st.zone')} description={t('st.zone.text')} status={status(shares.timezone)}>
        {shares.timezone
          ? <ZonePicker zone={zone} device={device} now={now} hourCycle={hourCycle} onPick={pickZone} />
          : <NotSharing title={t('st.zone.off')} text={t('st.zone.offText')} />}
      </Block>

      <Block title={t('st.dates')} description={t('st.dates.text')}
        status={<SaveStatus state={auto.stateFor('dates')} saved={t('st.saved')} />}>
        <Dates settings={auto.settings} hourCycle={hourCycle} onChange={(next) => auto.change('dates', next)} />
      </Block>

      <Block title={t('st.place')} description={t('st.place.text')} status={status(shares.location)}>
        {shares.location
          ? <PlaceFields place={place} onChange={editPlace} />
          : <NotSharing title={t('st.place.off')} text={t('st.place.offText')} />}
      </Block>

      <Block title={t('st.language')} description={t('st.language.text')}
        status={<SaveStatus state={auto.stateFor('language')} saved={t('st.saved')} />}>
        <Language settings={auto.settings} onChange={(next) => auto.change('language', next)} />
      </Block>
    </SettingsPage>
  );
}

/**
 * The zone the assistant uses, in a searchable list, with when it is now there and, when the device says something
 * else, "Use it". `zone` is empty when none is stored.
 */
function ZonePicker({ zone, device, now, hourCycle, onPick }: {
  zone: string;
  device: string;
  now: number;
  hourCycle: HourCycle;
  onPick: (zone: string) => void;
}) {
  const t = useText();
  const { locale } = useIntl();
  const known = useMemo(() => zoneNames().map((name) => ({ value: name, label: zoneLabel(name), description: offsetLabel(name, locale) })), [locale]);
  const options = useMemo(
    () => (!zone || known.some((option) => option.value === zone) ? known : [...known, { value: zone, label: zoneLabel(zone), description: offsetLabel(zone, locale) }]),
    [known, zone, locale],
  );
  const valid = validZone(zone);
  const time = valid ? createFormat(locale, zone, hourCycle).time(now) : '';
  const deviceDiffers = !(zone && sameZone(device, zone));

  return (
    <VStack gap={3}>
      <VStack gap={2} maxWidth={384}>
        <Selector label={t('st.zone.label')} isLabelHidden hasSearch searchPlaceholder={t('st.zone.search')} emptySearchText={t('st.zone.none')}
          placeholder={t('st.zone.unset')} options={options} value={zone || undefined}
          onChange={(next) => { if (next) onPick(next); }} />
        <Text type="supporting" color="secondary">
          {valid ? t('st.zone.now', { offset: offsetLabel(zone, locale, now), time }) : t('st.zone.unsetText')}
        </Text>
      </VStack>
      {deviceDiffers && (
        <Banner status="info" title={t('st.zone.device', { zone: displayZone(device), offset: offsetLabel(device, locale, now) })}
          endContent={<Button label={t('st.zone.useDevice')} size="sm" variant="secondary" onClick={() => onPick(device)} />} />
      )}
      <Text type="supporting" color="secondary">{t('st.zone.used')}</Text>
    </VStack>
  );
}

/** Week start and the clock, with a sample of each way to write the time. */
function Dates({ settings, hourCycle, onChange }: {
  settings: AccountSettings | null;
  hourCycle: HourCycle;
  onChange: (changes: Partial<AccountSettings>) => void;
}) {
  const t = useText();
  const { locale } = useIntl();
  const weekStart = settings?.week_start ?? DEFAULT_WEEK_START;
  const example = (cycle: HourCycle) => createFormat(locale, 'UTC', cycle).time(Date.UTC(2026, 0, 1, 14, 30));
  return (
    <VStack gap={6}>
      <VStack maxWidth={240}>
        <Selector label={t('st.week')} value={String(weekStart)}
          options={WEEK_STARTS.map((day) => ({ value: String(day), label: weekdayName(locale, day) }))}
          onChange={(value) => { if (value) onChange({ week_start: Number(value) }); }} />
      </VStack>
      <RadioList label={t('st.clock')} value={hourCycle} onChange={(value) => onChange({ hour_cycle: value as HourCycle })}>
        <RadioListItem value="h23" label={t('st.clock.24', { example: example('h23') })} />
        <RadioListItem value="h12" label={t('st.clock.12', { example: example('h12') })} />
      </RadioList>
    </VStack>
  );
}

/** The app's language. It is saved to the account like the clock, so it sits with the other saved settings. */
function Language({ settings, onChange }: { settings: AccountSettings | null; onChange: (changes: Partial<AccountSettings>) => void }) {
  const t = useText();
  const deviceLanguage = languageOf(typeof navigator === 'undefined' ? 'en' : navigator.language);
  const languages = [
    { value: DEVICE, label: t('st.language.device', { language: deviceLanguage === 'vi' ? 'Tiếng Việt' : 'English' }) },
    { value: 'en', label: 'English' },
    { value: 'vi', label: 'Tiếng Việt' },
  ];
  return (
    <VStack maxWidth={280}>
      <Selector label={t('st.language')} isLabelHidden options={languages}
        value={settings?.locale ? languageOf(settings.locale) : DEVICE}
        onChange={(value) => { if (value) onChange({ locale: value === DEVICE ? null : value }); }} />
    </VStack>
  );
}
