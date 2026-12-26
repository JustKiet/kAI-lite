import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { CircleAlert, Plug, WifiOff, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { TraceStep } from '../platform/client';
import { clock } from './live';
import { LiveStatus } from './Reply';
import type { Run } from './runs';
import { toolLabel } from './tools';

/** Every tool step the run knows about, from blocks or from the early trace. */
function stepsOf(run: Run): TraceStep[] {
  const fromBlocks = (run.contentBlocks ?? []).flatMap((block) => block.kind === 'trace' ? block.steps : []);
  return fromBlocks.length ? fromBlocks : run.trace ?? [];
}

/** One quiet line for what the reply is doing now: a dot, a plain label, an optional detail and the clock. */
export function RunStatus({ run, seconds, idle }: { run: Run; seconds: number; idle: boolean }) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const time = clock(seconds);
  if (run.stopRequested) {
    return <LiveStatus tone="muted" motion="none" label={t('stopping')} detail={t('chat.live.stoppingDetail')} clock={time} />;
  }
  switch (run.status) {
    case 'preparing': {
      const current = (run.submission?.files ?? []).find((file) => file.state === 'uploading' || file.state === 'processing');
      return <LiveStatus label={t('preparing')} detail={current ? `${current.file.name} · ${t(`file_${current.state}`)}` : undefined} clock={time} />;
    }
    case 'starting': return <LiveStatus label={t('chat.live.preparing')} clock={time} />;
    case 'reconnecting': return <LiveStatus tone="warning" label={t('reconnecting')} clock={time} />;
    case 'saving': return <LiveStatus motion="none" label={t('saving')} clock={time} />;
    case 'streaming': {
      if (idle) return <LiveStatus tone="warning" motion="pulse" label={t('chat.live.slow')} detail={t('chat.live.slowDetail')} clock={time} />;
      const pending = stepsOf(run).filter((step) => step.status === 'pending').at(-1);
      if (pending) return <LiveStatus label={toolLabel(intl, pending)} detail={pending.connectorName ?? undefined} clock={time} />;
      return <LiveStatus label={t(run.answer ? 'chat.live.writing' : 'chat.live.preparing')} clock={time} />;
    }
    default: return null;
  }
}

/** A banner with the issue, in the voice of ChatStates: what happened, what is safe, one way forward. */
export function RunIssue({ run, elapsed, retry, reconnect, edit, refresh, removeFile, dismiss }: {
  run: Run;
  /** Whole seconds the run went on before it failed, as measured on this screen. */
  elapsed?: number;
  retry?: () => void;
  reconnect?: () => void;
  edit?: () => void;
  refresh?: () => void;
  /** Takes the files that failed out of the draft. */
  removeFile?: () => void;
  dismiss: () => void;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const issue = run.issue;
  if (!issue) return null;
  let status: 'error' | 'warning' | 'info' = 'error';
  let title: string | undefined = t('chat.issue.notSent');
  let body: string = t(issue);
  let icon: LucideIcon = CircleAlert;
  let action: ReactNode;
  const secondary = (label: string, onClick: () => void) => <Button variant="secondary" size="sm" label={label} onClick={onClick} />;
  const ghost = (label: string, onClick: () => void) => <Button variant="ghost" size="sm" label={label} onClick={onClick} />;
  switch (issue) {
    case 'blocked':
      body = t('chat.issue.blocked');
      action = edit && secondary(t('editMessage'), edit);
      break;
    case 'upload_failed': {
      const failed = (run.submission?.files ?? []).filter((file) => file.state === 'failed');
      if (failed.some((file) => file.unreadable)) {
        title = t('chat.issue.fileUnusable');
        body = t('chat.issue.fileUnusableBody');
      }
      action = removeFile && failed.length > 0 && secondary(t('chat.issue.removeFile'), removeFile);
      break;
    }
    case 'not_ready':
      status = 'warning';
      action = edit && secondary(t('editMessage'), edit);
      break;
    case 'not_confirmed':
      status = 'warning';
      title = undefined;
      action = refresh && secondary(t('chat.issue.checkHistory'), refresh);
      break;
    case 'interrupted':
      status = 'warning';
      icon = WifiOff;
      title = t('chat.issue.connectionLost');
      body = t('chat.issue.connectionBody');
      action = (
        <>
          {reconnect && secondary(t('chat.issue.reconnect'), reconnect)}
          {ghost(t('chat.issue.keep'), dismiss)}
        </>
      );
      break;
    case 'failed':
      title = t('chat.issue.failed');
      body = elapsed ? t('chat.issue.failedAfter', { seconds: elapsed }) : t('chat.issue.failedBody');
      action = (
        <>
          {retry && secondary(t('chat.retry'), retry)}
          {ghost(t('chat.issue.dismiss'), dismiss)}
        </>
      );
      break;
    case 'history':
      status = 'warning';
      title = undefined;
      action = refresh && secondary(t('retry'), refresh);
      break;
    case 'upload_cancelled':
      status = 'info';
      title = undefined;
      icon = Plug;
      break;
    default:
      break;
  }
  return (
    <Banner status={status} title={title ?? body} description={title ? body : undefined} icon={<Icon icon={icon} size="sm" />}
      endContent={action || undefined} collapsible={false} />
  );
}
