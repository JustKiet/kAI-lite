import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { CircleX, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import { dateLocale } from '../calendar/format';
import type { Client } from '../platform/client';
import type { Preferences } from '../platform/identity';
import { toast } from '../shell/toast';
import { useConsentPrompt, useGrantConsent, usePreferences, useRevokeConsent } from './data';
import {
  consentGrant, consentOutdated, countryName, deviceTimeZone, emptyPlace, granted, placeOf, sourceFor, type Categories,
} from './logic';
import { Block, Confirm, PageFailed, PageSkeleton, SaveBar, SettingsPage, StatusLabel, useSaveShortcut } from './parts';
import { useListText, useText } from './text';

type Category = keyof Categories;
const CATEGORIES: Category[] = ['timezone', 'location'];

/** Settings › Privacy. */
export function Privacy({ client }: { client: Client }) {
  const t = useText();
  const prefs = usePreferences(client);
  if (prefs.isPending) return <PageSkeleton title={t('st.privacy')} />;
  if (prefs.isError) return <PageFailed title={t('st.privacy')} retry={() => void prefs.refetch()} />;
  return <PrivacyPage client={client} prefs={prefs.data} />;
}

function PrivacyPage({ client, prefs }: { client: Client; prefs: Preferences }) {
  const t = useText();
  const list = useListText();
  const { locale } = useIntl();
  const grant = useGrantConsent(client);
  const revoke = useRevokeConsent(client);
  const reopen = useConsentPrompt((state) => state.reset);
  // What the person has switched but not saved yet: only a category that differs from the saved choice counts.
  const [draft, setDraft] = useState<Partial<Categories>>({});
  const [failed, setFailed] = useState(false);
  const [stopping, setStopping] = useState<Category[]>([]);
  const [stopOpen, setStopOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const shares = granted(prefs.consent_categories);
  const wanted: Categories = { timezone: draft.timezone ?? shares.timezone, location: draft.location ?? shares.location };
  const flips = CATEGORIES.filter((category) => wanted[category] !== shares[category]);
  const sharing = shares.timezone || shares.location;
  const outdated = consentOutdated(prefs);
  const unset = !prefs.consent_version;
  const place = placeOf(prefs);
  const placeText = [place.city, place.region, place.country ? countryName(place.country, locale) : ''].filter(Boolean).join(', ');
  const holdsValue: Record<Category, boolean> = {
    timezone: Boolean(prefs.timezone),
    location: Boolean(place.country || place.region || place.city),
  };
  const recorded = prefs.consent_granted_at
    ? new Intl.DateTimeFormat(dateLocale(locale), { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(prefs.consent_granted_at))
    : undefined;

  const reason = list(flips.map((category) => t(`st.change.${category === 'timezone' ? 'zone' : 'place'}${wanted[category] ? 'On' : 'Off'}`)));

  function flip(category: Category, on: boolean) {
    setFailed(false);
    setDraft((current) => ({ ...current, [category]: on }));
  }

  function discard() {
    setFailed(false);
    setDraft({});
  }

  /** Saves what is switched, keeping what the other category has stored. */
  function commit() {
    const values = {
      timezone: wanted.timezone ? (prefs.timezone ?? deviceTimeZone()) : null,
      place: wanted.location ? place : emptyPlace,
    };
    const only = flips.length === 1 ? flips[0] : undefined;
    return grant.mutateAsync(consentGrant(prefs.current_consent_version, wanted, values, sourceFor(wanted))).then(() => {
      setDraft({});
      const key = only ? `st.privacy.${only === 'timezone' ? 'time' : 'place'}${wanted[only] ? 'On' : 'Off'}` : 'st.privacy.saved';
      toast({ tone: 'success', title: t(key) });
    });
  }

  function save() {
    if (!flips.length || grant.isPending) return;
    setFailed(false);
    // Withdrawing a category that holds a value deletes it: ask first.
    const losing = flips.filter((category) => !wanted[category] && holdsValue[category]);
    if (losing.length) { setStopping(losing); setStopOpen(true); return; }
    commit().catch(() => setFailed(true));
  }
  useSaveShortcut(save);

  const both = stopping.length > 1;
  const stopKey = both ? 'st.stopBoth' : stopping[0] === 'location' ? 'st.stopPlace' : 'st.stopZone';

  const rows: { category: Category; title: string; hint: string }[] = [
    {
      category: 'timezone', title: t('st.privacy.zone'),
      hint: prefs.timezone && shares.timezone ? t('st.privacy.zoneText', { zone: prefs.timezone }) : t('st.privacy.zoneTextNone'),
    },
    { category: 'location', title: t('st.privacy.place'), hint: t('st.privacy.placeText') },
  ];

  return (
    <SettingsPage title={t('st.privacy')} text={t('st.privacy.text')}
      bar={flips.length ? (
        <SaveBar count={flips.length} reason={reason} isSaving={grant.isPending} failure={failed ? t('st.privacy.failed') : undefined}
          onDiscard={discard} onSave={save} />
      ) : undefined}>
      <Block first title={t('st.privacy.share')}
        status={<StatusLabel variant={sharing ? 'success' : 'neutral'} label={t(sharing ? 'st.privacy.on' : 'st.privacy.off')} />}>
        {unset && (
          <Banner status="info" title={t('st.privacy.unset')} description={t('st.privacy.unsetText')}
            endContent={<Button label={t('st.privacy.choose')} size="sm" variant="secondary" onClick={reopen} />} />
        )}
        {outdated && (
          <Banner status="warning" title={t('st.privacy.outdated')}
            description={t('st.privacy.outdatedText', { version: prefs.consent_version ?? '', current: prefs.current_consent_version })}
            endContent={<Button label={t('st.privacy.review')} size="sm" variant="secondary" onClick={reopen} />} />
        )}
        <Text type="supporting" color="secondary">
          {recorded && prefs.consent_version
            ? t('st.privacy.recorded', { date: recorded, version: prefs.consent_version, state: t(outdated ? 'st.privacy.stale' : 'st.privacy.current') })
            : t('st.privacy.never')}
        </Text>
        <VStack gap={4}>
          {rows.map(({ category, title, hint }, index) => (
            <VStack key={category} gap={4}>
              {index > 0 && <Divider />}
              <Switch label={title} description={hint} value={wanted[category]} isDisabled={grant.isPending}
                labelPosition="start" labelSpacing="spread" onChange={(on) => flip(category, on)} />
              {category === 'location' && shares.location && (
                <Text color="secondary" role="status">
                  {placeText ? (
                    <>{t('st.privacy.sharedNow')} <Text weight="semibold" color="primary">{placeText}</Text></>
                  ) : (
                    <>{t('st.privacy.empty')} <Link href="/settings/time">{t('st.openTime')}</Link></>
                  )}
                </Text>
              )}
            </VStack>
          ))}
        </VStack>
      </Block>

      <Block title={t('st.delete')} description={t('st.delete.text')}>
        <HStack gap={4} vAlign="center">
          <StackItem size="fill">
            <VStack gap={1}>
              <Text weight="medium">{t('st.delete.title')}</Text>
              <Text type="supporting" color="secondary">{t('st.delete.hint')}</Text>
            </VStack>
          </StackItem>
          <Button label={t('st.delete.button')} variant="secondary" size="sm" icon={<Icon icon={Trash2} color="error" />}
            isDisabled={unset} isLoading={revoke.isPending} onClick={() => setDeleting(true)} />
        </HStack>
      </Block>

      <Block title={t('st.never')} description={t('st.never.text')}>
        <List edge="outset">
          {(['gps', 'ip', 'third'] as const).map((item) => (
            <ListItem key={item} itemKey={item} label={t(`st.never.${item}`)} startContent={<Icon icon={CircleX} color="secondary" />} />
          ))}
        </List>
      </Block>

      <Confirm isOpen={stopOpen} onClose={() => setStopOpen(false)} title={t(stopKey)} body={t(`${stopKey}Text`)}
        failure={t('st.privacy.failed')} actionLabel={t('st.stop')} run={commit} />

      <Confirm isOpen={deleting} onClose={() => setDeleting(false)} title={t('st.delete.confirm')} body={t('st.delete.confirmText')}
        failure={t('st.delete.failed')} actionLabel={t('st.delete.title')}
        run={async () => {
          await revoke.mutateAsync(undefined);
          setDraft({});
          // The record is gone, so the consent dialog would ask again at once: it waits for the next launch.
          useConsentPrompt.getState().setHandled();
          toast({ tone: 'success', title: t('st.delete.done') });
        }} />
    </SettingsPage>
  );
}
