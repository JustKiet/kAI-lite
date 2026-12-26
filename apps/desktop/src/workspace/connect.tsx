import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { Key } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { openExternal } from '../chat/Sources';
import type { Client } from '../platform/client';
import { useUntilExited } from '../shell/exit';
import { toast } from '../shell/toast';
import type { ConnectorInfo } from './kit';
import { useText } from './text';

export type Outcome = 'connected' | 'denied' | 'failed' | 'cancelled' | 'timed_out';
type Attempt = { id?: string; cancelled: boolean };

/** The shell waits three minutes for the browser to come back (see `session.rs`). */
const WAIT_SECONDS = 180;

const outcomeTone = { connected: 'success', denied: 'danger', failed: 'danger', cancelled: 'info', timed_out: 'warning' } as const;

/**
 * Connecting an account: a token dialog for header auth, or a browser round trip for OAuth.
 * The caller renders `dialogs` and calls `connect(connector)`.
 */
export function useConnectFlow(client: Client, onChange?: () => void) {
  const t = useText();
  const cache = useQueryClient();
  const [tokenFor, setTokenFor] = useState<ConnectorInfo>();
  const [browserFor, setBrowserFor] = useState<ConnectorInfo>();
  const [waiting, setWaiting] = useState(false);
  const [open, setOpen] = useState(false);
  const attempt = useRef<Attempt | undefined>(undefined);
  const latest = useRef(onChange);
  latest.current = onChange;

  const refresh = useCallback(() => {
    void cache.invalidateQueries({ queryKey: ['workspace-connectors'] });
    void cache.invalidateQueries({ queryKey: ['workspace-agents'] });
    latest.current?.();
  }, [cache]);

  useEffect(() => () => {
    const current = attempt.current;
    if (!current) return;
    current.cancelled = true;
    if (current.id) void invoke('cancel_connector_return', { id: current.id }).catch(() => undefined);
  }, []);

  const finish = useCallback((outcome: Outcome, name: string) => {
    toast({ tone: outcomeTone[outcome], title: t(`oauth_${outcome}`), description: outcome === 'connected' ? name : undefined });
    if (outcome === 'connected') refresh();
  }, [refresh, t]);

  const browse = useCallback(async (connector: ConnectorInfo) => {
    if (attempt.current) return;
    const current: Attempt = { cancelled: false };
    attempt.current = current;
    setWaiting(true);
    try {
      const { id, url } = await invoke<{ id: string; url: string }>('prepare_connector_return');
      current.id = id;
      if (current.cancelled) return;
      const response = await client.startConnectorOAuth(connector.id, url);
      if (current.cancelled) return;
      await openExternal(response.authorize_url);
      if (!current.cancelled) {
        const result = await invoke<Outcome>('wait_connector_return', { id });
        if (!current.cancelled) { setOpen(false); finish(result, connector.name); }
      }
    } catch {
      if (!current.cancelled) { setOpen(false); finish('failed', connector.name); }
    } finally {
      if (current.id) await invoke('cancel_connector_return', { id: current.id }).catch(() => undefined);
      if (attempt.current === current) { attempt.current = undefined; if (!current.cancelled) setWaiting(false); }
    }
  }, [client, finish]);

  /** Stops waiting. `quiet` skips the "stopped waiting" notice, for restarting. */
  const stop = useCallback((quiet = false) => {
    const current = attempt.current;
    if (!current) return;
    current.cancelled = true;
    attempt.current = undefined;
    if (current.id) void invoke('cancel_connector_return', { id: current.id }).catch(() => undefined);
    setWaiting(false);
    if (!quiet) { setOpen(false); finish('cancelled', ''); }
  }, [finish]);

  const connect = useCallback((connector: ConnectorInfo) => {
    if (connector.auth_type === 'header') { setTokenFor(connector); return; }
    if (connector.auth_type !== 'oauth2') return;
    setBrowserFor(connector);
    setOpen(true);
    void browse(connector);
  }, [browse]);

  const dialogs: ReactNode = (
    <>
      <TokenDialog client={client} connector={tokenFor} onClose={() => setTokenFor(undefined)} onConnected={refresh} />
      <WaitingDialog isOpen={open && waiting} name={browserFor?.name ?? ''} onHide={() => setOpen(false)} onCancel={() => stop()}
        onAgain={() => { stop(true); if (browserFor) { setOpen(true); void browse(browserFor); } }} />
    </>
  );

  /** Reopens the waiting dialog if the person closed it while the browser round trip continues. */
  const show = useCallback(() => setOpen(true), []);
  return { connect, dialogs, waiting, show };
}

/**
 * The token dialog exists only while it is open and for its exit: Astryx keeps a closed dialog's content in the page.
 * It remembers the last connector so the title stays while the dialog leaves.
 */
function TokenDialog({ client, connector, onClose, onConnected }: {
  client: Client; connector?: ConnectorInfo; onClose: () => void; onConnected: () => void;
}) {
  const shown = useRef<ConnectorInfo | undefined>(undefined);
  if (connector) shown.current = connector;
  const present = useUntilExited(Boolean(connector), 240);
  if (!present || !shown.current) return null;
  return <TokenForm key={shown.current.id} client={client} connector={shown.current} isOpen={Boolean(connector)} onClose={onClose} onConnected={onConnected} />;
}

function TokenForm({ client, connector, isOpen, onClose, onConnected }: {
  client: Client; connector: ConnectorInfo; isOpen: boolean; onClose: () => void; onConnected: () => void;
}) {
  const t = useText();
  const [secret, setSecret] = useState('');
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const leave = () => { if (!pending) onClose(); };

  async function submit() {
    if (!isOpen || !secret || pending) return;
    setPending(true);
    setFailure(undefined);
    try {
      await client.setCredential(connector.id, secret);
      onConnected();
      const probe = await client.testConnector(connector.id);
      onConnected();
      if (probe.status !== 'ok') { setFailure(probe.error || t('ws.connect.rejected')); return; }
      setSecret('');
      toast({ tone: 'success', title: t('ws.connect.done', { name: connector.name }),
        description: probe.tools?.length ? t('ws.connect.tools', { count: probe.tools.length }) : undefined });
      onClose();
    } catch {
      setFailure(t('ws.connect.failed'));
    } finally {
      setPending(false);
    }
  }

  const header = connector.header_name || 'Authorization';
  const prefix = connector.header_prefix ?? (connector.header_name ? '' : 'Bearer ');
  return (
    <Dialog isOpen={isOpen} onOpenChange={(next) => { if (!next) leave(); }} purpose="form" width={440}>
      <Layout
        header={<DialogHeader title={t('ws.connect.title', { name: connector.name })} onOpenChange={pending ? undefined : (next) => { if (!next) leave(); }} />}
        content={(
          <LayoutContent>
            <VStack gap={4}>
              {failure && <Banner status="error" title={failure} role="alert" />}
              <TextInput
                label={t('ws.connect.token')}
                type="password"
                startIcon={<Icon icon={Key} />}
                value={secret}
                onChange={setSecret}
                onEnter={() => void submit()}
                placeholder={t('ws.connect.tokenPlaceholder')}
                autoComplete="new-password"
                hasAutoFocus
                description={t('ws.connect.tokenHint', { header, prefix })}
              />
            </VStack>
          </LayoutContent>
        )}
        footer={(
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={t('cancel')} variant="secondary" isDisabled={pending} onClick={leave} />
              <Button label={t('ws.connect.submit')} variant="primary" isLoading={pending} isDisabled={!secret || pending} onClick={() => void submit()} />
            </HStack>
          </LayoutFooter>
        )}
      />
    </Dialog>
  );
}

/** "Waiting for your browser…": a spinner, a countdown, Cancel and "Open browser again". */
function WaitingDialog({ isOpen, name, onHide, onCancel, onAgain }: {
  isOpen: boolean; name: string; onHide: () => void; onCancel: () => void; onAgain: () => void;
}) {
  const shown = useRef('');
  if (name) shown.current = name;
  const present = useUntilExited(isOpen, 240);
  if (!present) return null;
  return <WaitingBody isOpen={isOpen} name={name || shown.current} onHide={onHide} onCancel={onCancel} onAgain={onAgain} />;
}

function WaitingBody({ isOpen, name, onHide, onCancel, onAgain }: {
  isOpen: boolean; name: string; onHide: () => void; onCancel: () => void; onAgain: () => void;
}) {
  const t = useText();
  const [left, setLeft] = useState(WAIT_SECONDS);

  useEffect(() => {
    if (!isOpen) return;
    setLeft(WAIT_SECONDS);
    const started = Date.now();
    const timer = window.setInterval(() => setLeft(Math.max(0, WAIT_SECONDS - Math.floor((Date.now() - started) / 1000))), 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, name]);

  return (
    <Dialog isOpen={isOpen} onOpenChange={(next) => { if (!next) onHide(); }} purpose="info" width={440}>
      <Layout
        header={<DialogHeader title={t('ws.wait.title')} onOpenChange={(next) => { if (!next) onHide(); }} />}
        content={(
          <LayoutContent>
            <VStack gap={3}>
              <HStack gap={3} vAlign="center" role="status">
                <HStack aria-hidden="true" vAlign="center"><Spinner size="sm" /></HStack>
                <Text color="secondary">{t('ws.wait.text', { name })}</Text>
              </HStack>
              <Text color="secondary" hasTabularNumbers>
                {t('ws.wait.left', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}
              </Text>
            </VStack>
          </LayoutContent>
        )}
        footer={(
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={t('cancel')} variant="secondary" onClick={onCancel} />
              <Button label={t('ws.wait.again')} variant="primary" onClick={onAgain} />
            </HStack>
          </LayoutFooter>
        )}
      />
    </Dialog>
  );
}
