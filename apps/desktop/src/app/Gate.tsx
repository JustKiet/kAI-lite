import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { Icon } from '@astryxdesign/core/Icon';
import { Spinner } from '@astryxdesign/core/Spinner';
import { VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { ArrowRight, CircleAlert, Lock, ShieldAlert, Sparkles } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useIntl } from 'react-intl';

export type GateStatus = 'loading' | 'idle' | 'signingIn' | 'signingOut';

/** A standalone page has no shell around it, so it paints its own body background (as the Astryx login template does). */
const pageStyle: CSSProperties = { backgroundColor: 'var(--color-background-body)' };

const errorMessages: Record<string, string> = {
  session_expired: 'expired',
  account_removed: 'removed',
  no_access: 'noAccess',
  callback_unavailable: 'callback',
  sign_in_cancelled: 'cancelled',
  sign_in_timed_out: 'timedOut',
};

/** Full-page states before the app: loading, error, removed and no access. None is blank. Built from the Astryx login template. */
export function Gate({ status, error, logIn, desktop }: {
  status: GateStatus; error: unknown; logIn: () => void; desktop: boolean;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const code = error == null ? undefined : String(error);
  const busy = status !== 'idle';
  const removed = code === 'account_removed';
  const denied = code === 'no_access';
  const failed = code != null && !removed && !denied;

  let icon = null;
  let title = t('gate.welcome');
  let body = t('gate.welcomeBody');
  if (busy) {
    icon = <Spinner size="md" label={t('loading')} />;
    title = t(status === 'signingOut' ? 'gate.signingOut' : status === 'signingIn' ? 'gate.finishInBrowser' : 'gate.signingIn');
    body = t(status === 'signingIn' ? 'openingBrowser' : 'gate.checking');
  } else if (removed) {
    icon = <Icon icon={Lock} size="lg" />;
    title = t('gate.removedTitle');
  } else if (denied) {
    icon = <Icon icon={ShieldAlert} size="lg" />;
    title = t('gate.noAccessTitle');
  } else if (failed) {
    icon = <Icon icon={CircleAlert} size="lg" />;
    title = t(code === 'session_expired' ? 'gate.expiredTitle' : 'gate.errorTitle');
  }

  return (
    <Center role="main" axis="both" padding={6} minHeight="100%" style={pageStyle}>
      <VStack gap={4} hAlign="center" width="100%" maxWidth={400}>
        <VStack gap={2} hAlign="center">
          <Icon icon={Sparkles} size="lg" />
          <Text weight="bold" size="lg">kAI</Text>
        </VStack>
        <Card padding={8} width="100%">
          <VStack gap={4} hAlign="stretch">
            <VStack gap={2} hAlign="center">
              {icon}
              <Heading level={2} accessibilityLevel={1}>{title}</Heading>
              {busy ? <Text color="secondary" size="sm" role="status">{body}</Text>
                : !code && <Text color="secondary" size="sm">{desktop ? body : t('appOnly')}</Text>}
            </VStack>
            {!busy && code && (
              <Banner
                role="alert"
                status={code === 'session_expired' ? 'warning' : 'error'}
                title={t(errorMessages[code] ?? 'authError')}
                container="card"
              />
            )}
            {desktop && !busy && (
              <Button
                label={t('signInWithBrowser')}
                variant={removed ? 'secondary' : 'primary'}
                size="lg"
                endContent={code ? undefined : <Icon icon={ArrowRight} />}
                onClick={logIn}
              />
            )}
            {failed && code && !errorMessages[code] && <Text type="supporting" size="sm" color="secondary">{code}</Text>}
          </VStack>
        </Card>
      </VStack>
    </Center>
  );
}
