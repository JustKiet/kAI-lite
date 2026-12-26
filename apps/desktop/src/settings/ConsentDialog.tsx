import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Client } from '../platform/client';
import type { Preferences } from '../platform/identity';
import { toast } from '../shell/toast';
import { useConsentPrompt, useGrantConsent } from './data';
import {
  consentGrant, consentOutdated, deviceTimeZone, emptyPlace, granted, placeOf, placeValid, sourceFor, type Categories, type Place,
} from './logic';
import { PlaceFields } from './PlaceFields';
import { useText } from './text';

type View = 'ask' | 'customize';

/**
 * The first-use (and new-version) consent dialog: a short ask with three answers, and a "Choose what to share" view
 * behind Customize. The ask has no close button; Esc or a click outside still closes it without recording anything, so
 * chat is never blocked. Only the buttons record a choice.
 */
export function ConsentDialog({ client, prefs, isOpen, onClose }: {
  client: Client;
  prefs: Preferences;
  isOpen: boolean;
  /** Closed without an answer. */
  onClose: () => void;
}) {
  const t = useText();
  const grant = useGrantConsent(client);
  const outdated = consentOutdated(prefs);
  const existing = granted(prefs.consent_categories);
  const hasExisting = existing.timezone || existing.location;
  const device = deviceTimeZone();
  const primary = useRef<HTMLButtonElement>(null);

  const [view, setView] = useState<View>('ask');
  const [categories, setCategories] = useState<Categories>(hasExisting ? existing : { timezone: true, location: false });
  const [place, setPlace] = useState<Place>(placeOf(prefs));
  const [failed, setFailed] = useState(false);

  // Every time the dialog opens it starts from the ask, with what is stored.
  useEffect(() => {
    if (!isOpen) return;
    setView('ask');
    setFailed(false);
    setCategories(hasExisting ? existing : { timezone: true, location: false });
    setPlace(placeOf(prefs));
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // The recommended answer takes focus on the ask, so Enter gives it. The dialog places focus itself as it opens, so this waits for that.
  useEffect(() => {
    if (!isOpen || view !== 'ask') return;
    const id = setTimeout(() => primary.current?.focus(), 0);
    return () => clearTimeout(id);
  }, [isOpen, view]);

  const pending = grant.isPending;
  const valid = placeValid(place);

  function send(next: Categories, values: { timezone: string | null; place: Place }) {
    setFailed(false);
    grant.mutate(consentGrant(prefs.current_consent_version, next, values, sourceFor(next)), {
      onSuccess: () => {
        useConsentPrompt.getState().setHandled();
        toast({ tone: 'success', title: t('consent.saved') });
      },
      onError: () => setFailed(true),
    });
  }

  const decline = () => send({ timezone: false, location: false }, { timezone: null, place: emptyPlace });
  /** The primary answer: keep what was agreed to before, or share the device's time zone and nothing else. */
  const accept = () => hasExisting
    ? send(existing, { timezone: prefs.timezone, place: placeOf(prefs) })
    : send({ timezone: true, location: false }, { timezone: device, place: emptyPlace });
  const save = () => {
    if (!valid || pending) return;
    send(categories, { timezone: categories.timezone ? (prefs.timezone ?? device) : null, place: categories.location ? place : emptyPlace });
  };

  const alert = failed && (
    <VStack role="alert">
      <Banner status="error" title={t('consent.failed')} />
    </VStack>
  );
  const customize = view === 'customize';

  return (
    <Dialog isOpen={isOpen} onOpenChange={(next) => { if (!next && !pending) onClose(); }} width={440}>
      <Layout
        header={(
          <DialogHeader
            title={t(customize ? 'consent.customizeTitle' : outdated ? 'consent.titleUpdated' : 'consent.title')}
            onOpenChange={customize ? (next) => { if (!next && !pending) onClose(); } : undefined}
          />
        )}
        content={(
          <LayoutContent>
            {customize ? (
              <VStack gap={4}>
                <Switch label={t('consent.zone')} description={t('consent.zoneDetected', { zone: device })} value={categories.timezone}
                  isDisabled={pending} labelPosition="start" labelSpacing="spread"
                  onChange={(timezone) => setCategories({ ...categories, timezone })} />
                <Switch label={t('consent.place')} description={t('consent.placeText')} value={categories.location}
                  isDisabled={pending} labelPosition="start" labelSpacing="spread"
                  onChange={(location) => setCategories({ ...categories, location })} />
                {categories.location && <PlaceFields place={place} onChange={setPlace} onEnter={save} layout="stack" />}
                {alert}
              </VStack>
            ) : (
              <VStack gap={4}>
                <HStack><Badge variant="warning" label={t(outdated ? 'consent.kickerUpdated' : 'consent.kicker')} /></HStack>
                <Text>{t('consent.body')}</Text>
                <HStack gap={2} vAlign="start">
                  <Icon icon={ShieldCheck} color="secondary" />
                  <Text type="supporting">
                    <Text type="supporting" weight="semibold" color="primary">{t('consent.never')}</Text> {t('consent.neverText')}
                  </Text>
                </HStack>
                {alert}
              </VStack>
            )}
          </LayoutContent>
        )}
        footer={(
          <LayoutFooter>
            {customize ? (
              <HStack gap={2} hAlign="between" vAlign="center">
                <Button label={t('consent.back')} variant="ghost" isDisabled={pending} onClick={() => setView('ask')} />
                <HStack gap={2}>
                  <Button label={t('consent.decline')} variant="secondary" isDisabled={pending} onClick={decline} />
                  <Button label={t('consent.save')} variant="primary" isLoading={pending} isDisabled={!valid} onClick={save} />
                </HStack>
              </HStack>
            ) : (
              <HStack gap={2} hAlign="end" vAlign="center" wrap="wrap">
                <Button label={t('consent.decline')} variant="ghost" isDisabled={pending} onClick={decline} />
                <Button label={t('consent.customize')} variant="secondary" isDisabled={pending} onClick={() => setView('customize')} />
                <Button ref={primary} label={t(hasExisting ? 'consent.keep' : 'consent.zoneOnly')} variant="primary" isLoading={pending} onClick={accept} />
              </HStack>
            )}
          </LayoutFooter>
        )}
      />
    </Dialog>
  );
}
