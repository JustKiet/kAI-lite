import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { InputGroup } from '@astryxdesign/core/InputGroup';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { Client } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import type { ConnectorInput, Probe, Scope } from '../platform/workspace';
import { useUntilExited } from '../shell/exit';
import { toast } from '../shell/toast';
import type { ConnectorInfo } from './kit';
import { ScopePicker, personalScope } from './shared';
import { useText } from './text';

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

/** The probe answers with more than the shared `Probe` type declares. */
interface ProbeInfo extends Probe {
  suggested_slug?: string | null;
  server_name?: string | null;
  requires_auth?: boolean;
  oauth_scopes?: string[] | null;
}

type Auth = ConnectorInput['auth_type'];

function isUrl(value: string) {
  try { return /^https?:$/.test(new URL(value).protocol); } catch { return false; }
}

/**
 * "Add MCP server" and, with `item`, "Edit server": test the URL first, then save. Astryx keeps a closed dialog's
 * content in the page, so the form exists only while the dialog is open (and leaving), and starts fresh each time.
 */
export function ConnectorDialog({ client, identity, item, isOpen, onClose, onSaved }: {
  client: Client; identity: WorkspaceIdentity; item?: ConnectorInfo; isOpen: boolean; onClose: () => void;
  onSaved: (saved: ConnectorInfo, created: boolean) => void;
}) {
  // The server being edited is cleared as the dialog closes; keep it on screen until the dialog has left.
  const shown = useRef(item);
  if (isOpen) shown.current = item;
  const present = useUntilExited(isOpen, 240);
  if (!present) return null;
  return (
    <ConnectorForm key={shown.current?.id ?? 'new'} client={client} identity={identity} item={shown.current} isOpen={isOpen}
      onClose={onClose} onSaved={onSaved} />
  );
}

function ConnectorForm({ client, identity, item, isOpen, onClose, onSaved }: {
  client: Client; identity: WorkspaceIdentity; item?: ConnectorInfo; isOpen: boolean; onClose: () => void;
  onSaved: (saved: ConnectorInfo, created: boolean) => void;
}) {
  const t = useText();
  const cache = useQueryClient();
  const [url, setUrl] = useState(item?.url ?? '');
  const [name, setName] = useState(item?.name ?? '');
  const [slug, setSlug] = useState(item?.slug ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [auth, setAuth] = useState<Auth>(item?.auth_type ?? 'none');
  const [transport, setTransport] = useState<ConnectorInput['transport']>(item?.transport ?? 'streamable_http');
  const [headerName, setHeaderName] = useState(item?.header_name ?? '');
  const [headerPrefix, setHeaderPrefix] = useState(item?.header_prefix ?? '');
  const [scopesText, setScopesText] = useState(item?.oauth_scopes?.join(' ') ?? '');
  const [scope, setScope] = useState<Scope>(personalScope);
  const [urlLeft, setUrlLeft] = useState(false);
  const [touched, setTouched] = useState({ name: Boolean(item), slug: Boolean(item), auth: Boolean(item) });

  const input = (): ConnectorInput => ({
    name: name.trim(), url: url.trim(), description, transport, auth_type: auth,
    oauth_scopes: auth === 'oauth2' ? scopesText.split(/\s+/).filter(Boolean) : undefined,
    header_name: auth === 'header' ? headerName.trim() || undefined : undefined,
    header_prefix: auth === 'header' ? headerPrefix || undefined : undefined,
  });

  const probe = useMutation({
    mutationFn: () => client.probeConnector(input()) as Promise<ProbeInfo>,
    onSuccess: (result) => {
      if (!touched.name && !name.trim() && result.server_name) setName(result.server_name);
      if (!touched.slug && !slug && result.suggested_slug) setSlug(result.suggested_slug);
      if (!touched.auth && result.suggested_auth_type) setAuth(result.suggested_auth_type);
      if (auth !== 'header' && !scopesText && result.oauth_scopes?.length) setScopesText(result.oauth_scopes.join(' '));
    },
  });

  const save = useMutation({
    mutationFn: () => client.saveConnector(item?.id, item ? input()
      : { ...input(), ...(slug.trim() ? { slug: slug.trim() } : {}), ...scope } as ConnectorInput & Partial<Scope>),
    onSuccess: (saved) => {
      void cache.invalidateQueries({ queryKey: ['workspace-connectors'] });
      void cache.invalidateQueries({ queryKey: ['workspace-agents'] });
      toast({ tone: 'success', title: t(item ? 'workspaceSaved' : 'ws.cx.added', { name: saved.name }), description: item ? saved.name : undefined });
      onSaved(saved as ConnectorInfo, !item);
    },
  });

  const slugBad = Boolean(slug.trim()) && !SLUG.test(slug.trim());
  // Only complain about the address once the field has been left, not while it is being typed.
  const urlBad = urlLeft && Boolean(url.trim()) && !isUrl(url.trim());
  const ready = Boolean(name.trim() && isUrl(url.trim()) && !slugBad);
  const result = probe.data;
  const found = result?.tools?.length ?? 0;
  // A server that answers 401 is reachable; it just wants a sign-in before it lists its tools.
  const reached = result?.status === 'ok' || result?.status === 'unauthorized';
  const kind = result?.suggested_auth_type;
  const signIn = kind === 'oauth2' ? 'ws.cx.foundOauth' : kind === 'header' ? 'ws.cx.foundHeader' : kind === 'none' ? 'ws.cx.foundNone' : undefined;
  const submit = () => { if (ready && !save.isPending) save.mutate(); };

  return (
    <Dialog isOpen={isOpen} onOpenChange={(next) => { if (!next) onClose(); }} purpose="form" width={520}>
      <Layout
        header={<DialogHeader title={t(item ? 'ws.cx.editTitle' : 'ws.cx.addTitle')} onOpenChange={(next) => { if (!next) onClose(); }} />}
        content={(
          <LayoutContent>
            <VStack gap={4}>
              <InputGroup label={t('connectorUrl')} description={t('ws.cx.urlHint')}
                status={urlBad ? { type: 'error', message: t('ws.cx.urlInvalid') } : undefined}>
                <TextInput
                  label={t('ws.cx.urlField')}
                  isLabelHidden
                  inputMode="url"
                  autoComplete="off"
                  hasSpellCheck={false}
                  placeholder="https://"
                  hasAutoFocus={!item}
                  value={url}
                  onChange={(next) => { setUrl(next); if (probe.data) probe.reset(); }}
                  onBlur={() => setUrlLeft(true)}
                  onEnter={submit}
                  status={urlBad ? { type: 'error' } : undefined}
                />
                <Button label={t('ws.cx.test')} variant="secondary" isLoading={probe.isPending}
                  isDisabled={!isUrl(url.trim()) || probe.isPending} onClick={() => probe.mutate()} />
              </InputGroup>

              {probe.isPending && <Text type="supporting" role="status">{t('testingConnector')}</Text>}
              {result && reached && (
                <Banner status="success" title={t('ws.cx.reachable')}
                  description={`${t(result.status === 'ok' ? 'ws.cx.found' : 'ws.cx.foundLocked', { count: found })}${signIn ? ` ${t(signIn)}` : ''}`} />
              )}
              {result && !reached && (
                <Banner status="error" title={t('ws.cx.unreachable')} description={result.error || result.status.replaceAll('_', ' ')} />
              )}
              {probe.isError && <Banner status="error" title={t('connectorTestFailed')} />}

              <FormLayout>
                <TextInput label={t('name')} value={name} onEnter={submit}
                  onChange={(next) => { setName(next.slice(0, 255)); setTouched((current) => ({ ...current, name: true })); }} />
                {!item && (
                  <TextInput label={t('ws.cx.id')} value={slug} description={t('ws.cx.idHint')} onEnter={submit}
                    status={slugBad ? { type: 'error', message: t('ws.skills.commandInvalid') } : undefined}
                    onChange={(next) => { setSlug(next.slice(0, 64)); setTouched((current) => ({ ...current, slug: true })); }} />
                )}
                <TextInput label={t('description')} value={description} onChange={setDescription} onEnter={submit} />

                <RadioList label={t('connectorAuth')} orientation="horizontal" value={auth}
                  description={t(auth === 'oauth2' ? 'ws.cx.authOauthHint' : auth === 'header' ? 'ws.cx.authHeaderHint' : 'ws.cx.authNoneHint')}
                  onChange={(next) => { setAuth(next as Auth); setTouched((current) => ({ ...current, auth: true })); }}>
                  <RadioListItem value="none" label={t('ws.cx.authNone')} />
                  <RadioListItem value="header" label={t('headerAuth')} />
                  <RadioListItem value="oauth2" label={t('ws.cx.authOauth')} />
                </RadioList>

                {!item && (
                  <ScopePicker identity={identity} scope={scope} change={setScope} label={t('ws.cx.whoAdds')} description={t('ws.cx.whoAddsHint')} />
                )}
              </FormLayout>

              <Collapsible trigger={<Text weight="medium">{t('ws.cx.advanced')}</Text>} defaultIsOpen={false} chevronPosition="start">
                <VStack gap={4} paddingBlockStart={3}>
                  <Selector label={t('connectorTransport')} value={transport} width={240}
                    options={[{ value: 'streamable_http', label: t('transportHttp') }, { value: 'sse', label: 'SSE' }]}
                    onChange={(next) => setTransport(next as ConnectorInput['transport'])} />
                  {auth === 'header' && (
                    <FormLayout direction="horizontal">
                      <TextInput label={t('headerName')} placeholder="Authorization" value={headerName} onChange={setHeaderName} />
                      <TextInput label={t('headerPrefix')} placeholder="Bearer " value={headerPrefix} onChange={setHeaderPrefix} />
                    </FormLayout>
                  )}
                  {auth === 'oauth2' && <TextInput label={t('oauthScopes')} value={scopesText} onChange={setScopesText} />}
                </VStack>
              </Collapsible>

              {save.isError && <Banner status="error" title={t('updateFailed')} role="alert" />}
            </VStack>
          </LayoutContent>
        )}
        footer={(
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={t('cancel')} variant="secondary" isDisabled={save.isPending} onClick={onClose} />
              <Button label={t(item ? 'save' : auth === 'none' ? 'ws.cx.add' : 'ws.cx.addConnect')} variant="primary"
                isLoading={save.isPending} isDisabled={!ready || save.isPending} onClick={submit} />
            </HStack>
          </LayoutFooter>
        )}
      />
    </Dialog>
  );
}
