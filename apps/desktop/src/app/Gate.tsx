import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Globe, KeyRound } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useIntl } from 'react-intl';
import type { SignInMethod } from '../platform/session';
import googleMark from './google.svg';
import { Pitch } from './Pitch';
import { Silk } from './Silk';
import silk from './silk.webp';
import { useSmoothCorners } from './smoothCorners';
import wordmark from './wordmark.svg';

export type GateStatus = 'loading' | 'idle' | 'resuming' | 'signingIn' | 'signingOut';

/** Silk in the kAI cobalt: a rounded panel on the left, or the whole of a narrow window. */
const silkStyle: CSSProperties = { background: `url(${silk}) left bottom / cover no-repeat`, position: 'relative' };
const wordmarkStyle: CSSProperties = {
  position: 'absolute', insetInlineStart: 'var(--spacing-12)', insetBlockEnd: 'var(--spacing-12)', width: '28%', maxWidth: 240,
};
/** Above the silk in a narrow window, where the card floats on it. The pitch hangs from it and is sized by its width. */
const aboveStyle: CSSProperties = { position: 'relative', containerType: 'inline-size' };
const cardStyle = {
  backgroundColor: 'var(--color-background-surface)', padding: 'var(--spacing-10)',
  // Everything on the card is as round as the card: a pill button and a soft banner.
  '--radius-element': 'var(--radius-full)', '--radius-container': 'var(--radius-page)',
} as CSSProperties;
/** Beside the silk the card and all on it grow with the window, so the two stay in proportion. */
const wideCardStyle = {
  ...cardStyle, minHeight: 'min(46vh, 620px)', padding: 'clamp(48px, 4.2vw, 88px)',
  '--text-display-1-size': 'clamp(32px, 2.4vw, 54px)', '--text-body-size': 'clamp(16px, 1.05vw, 22px)',
  '--text-label-size': 'clamp(16px, 1.05vw, 22px)', '--size-element-lg': 'clamp(48px, 3.1vw, 68px)',
} as CSSProperties;
const wideSize = { width: 'min(82%, 70vh, 900px)' };
const centredSize = { width: '100%', maxWidth: 400 };
/** Astryx's page surface, one step from the card's. One row that fills the window, so both sides do. */
const pageStyle: CSSProperties = {
  backgroundColor: 'var(--color-background-body)', boxSizing: 'border-box', gridTemplateRows: '100%',
  paddingBlock: 'clamp(24px, 2.5vw, 48px)', paddingInlineStart: 'clamp(32px, 4vw, 80px)',
  // The silk is a portrait, about 4:5, until a narrow window needs it slimmer.
  gridTemplateColumns: 'min(46vw, 73vh) minmax(0, 1fr)',
  // The card's side runs to the window's edge, so the card is centred between that and the silk.
  paddingInlineEnd: 0,
};
const cardRadius = 48;
const silkRadius = 56;
const markStyle: CSSProperties = { display: 'block', width: 'var(--spacing-5)', height: 'var(--spacing-5)' };
/** On the card in a narrow window: the wordmark in the colour of the text, so it shows in light and dark. */
const cardWordmarkStyle: CSSProperties = {
  aspectRatio: '187 / 100', width: 30, backgroundColor: 'var(--color-text-primary)', mask: `url("${wordmark}") center / contain no-repeat`,
};

const errorMessages: Record<string, string> = {
  session_expired: 'expired',
  account_removed: 'removed',
  no_access: 'noAccess',
  callback_unavailable: 'callback',
  sign_in_cancelled: 'cancelled',
  sign_in_timed_out: 'timedOut',
};

/**
 * Full-page states before the app: loading, signing in, error, removed and no access. None is blank. The sign-in card
 * floats on the page beside a rounded panel of silk. A narrow window has only the card, on the silk.
 */
export function Gate({ status, error, logIn, desktop, method, remembered }: {
  status: GateStatus; error: unknown; logIn: (another?: boolean) => void; desktop: boolean; method?: SignInMethod;
  /** The name of the account that can continue. */
  remembered?: string;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const wide = useMediaQuery('(min-width: 960px) and (min-height: 640px)', true);
  const roomy = useMediaQuery('(min-width: 1200px) and (min-height: 760px)', true);
  const card = useSmoothCorners<HTMLDivElement>(cardRadius);
  const silkPanel = useSmoothCorners<HTMLDivElement>(silkRadius);
  const code = error == null ? undefined : String(error);
  const signingIn = status === 'signingIn';
  const busy = signingIn || status === 'resuming';
  const checking = status === 'loading' || status === 'signingOut';

  let title = t(remembered ? 'gate.welcomeBack' : 'gate.welcome');
  if (status === 'signingOut') title = t('gate.signingOut');
  else if (status === 'loading') title = t('gate.signingIn');
  else if (code === 'account_removed') title = t('gate.removedTitle');
  else if (code === 'no_access') title = t('gate.noAccessTitle');
  else if (code === 'session_expired') title = t('gate.expiredTitle');
  else if (code) title = t('gate.errorTitle');

  const provider = {
    google: { label: t('gate.continueGoogle'), icon: <img src={googleMark} alt="" style={markStyle} /> },
    authelia: { label: t('gate.continueAuthelia'), icon: <Icon icon={KeyRound} /> },
    browser: { label: t('signInWithBrowser'), icon: <Icon icon={Globe} /> },
  }[method ?? 'browser'];
  let label = remembered ? intl.formatMessage({ id: 'gate.continueAs' }, { name: remembered }) : provider.label;
  if (signingIn) label = t('gate.finishInBrowser');
  else if (busy) label = t('gate.signingIn');
  const body = remembered ? 'gate.welcomeBackBody' : 'gate.welcomeBody';

  const signIn = (
    <VStack role="main" {...(wide ? wideSize : centredSize)} style={aboveStyle}>
      {wide && roomy && <Pitch />}
      <VStack ref={card} gap={wide ? 10 : 8} hAlign="stretch" vAlign="center" style={wide ? wideCardStyle : cardStyle}>
        <VStack gap={8} hAlign="stretch">
          {!wide && <VStack role="img" aria-label="kAI" style={cardWordmarkStyle} />}
          <VStack gap={2}>
            <Heading level={1} type={wide ? 'display-1' : undefined}>{title}</Heading>
            {checking ? (
              <HStack gap={2} vAlign="center">
                <Spinner size="sm" label={t('loading')} />
                <Text color="secondary" role="status">{t(status === 'loading' ? 'gate.checking' : 'loading')}</Text>
              </HStack>
            ) : !code && <Text color="secondary">{t(desktop ? body : 'appOnly')}</Text>}
          </VStack>
          {!checking && code && (
            <Banner
              role="alert"
              status={code === 'session_expired' ? 'warning' : 'error'}
              title={t(errorMessages[code] ?? 'authError')}
              description={errorMessages[code] ? undefined : code}
              container="card"
            />
          )}
        </VStack>
        <VStack gap={8} hAlign="stretch">
          {desktop && !checking && (
            <VStack gap={3} hAlign="stretch">
              <Button
                label={label}
                icon={busy ? undefined : provider.icon}
                variant="secondary"
                size="lg"
                width="100%"
                isLoading={busy}
                onClick={() => logIn()}
              />
              {remembered && !busy && (
                <Button label={t('gate.anotherAccount')} variant="ghost" size="lg" width="100%" onClick={() => logIn(true)} />
              )}
              {signingIn && <Text color="secondary" role="status">{t('openingBrowser')}</Text>}
            </VStack>
          )}
          {!remembered && <Text color="secondary">{t('gate.needAccess')}</Text>}
        </VStack>
      </VStack>
    </VStack>
  );

  if (!wide) return <Center axis="both" padding={6} height="100%" style={silkStyle}><Silk />{signIn}</Center>;
  return (
    <Grid columns={2} height="100%" style={pageStyle}>
      <VStack ref={silkPanel} height="100%" style={silkStyle}>
        <Silk />
        <img src={wordmark} alt="kAI" style={wordmarkStyle} />
      </VStack>
      <VStack vAlign="center" hAlign="center" height="100%">{signIn}</VStack>
    </Grid>
  );
}
