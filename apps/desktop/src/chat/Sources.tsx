import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useClipboard } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, Check, Copy, Download, ExternalLink, FileText, Image as ImageIcon, Table2, X, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { ApiError, storageRequest, type Artifact, type Citation, type Client } from '../platform/client';
import { toast } from '../shell/toast';
import { formatSize, hostOf, typeName } from './format';
import { externalUrl, openExternal } from './links';
import { useEntrance } from '../shell/entrance';

export { externalUrl, openExternal };

const PreviewBody = lazy(() => import('./previews').then((module) => ({ default: module.PreviewBody })));
const previewByteLimit = 24 * 1024 * 1024;

export type Panel =
  | { type: 'sources'; citations: Citation[]; focus?: number }
  | { type: 'document'; id: string; title: string }
  /** `auto`: the agent wrote the file during a live reply and the panel opened by itself, so it leaves the keyboard alone. */
  | { type: 'artifact'; file: Artifact; auto?: boolean };

export type PreviewKind = 'image' | 'pdf' | 'docx' | 'xlsx' | 'text';

export function previewKind(name: string, mime: string): PreviewKind | undefined {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'].includes(extension)
    || /^(image\/(png|jpeg|gif|webp|avif))$/.test(mime)) return 'image';
  if (extension === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (extension === 'docx') return 'docx';
  if (extension === 'xlsx') return 'xlsx';
  if (mime.startsWith('text/') || ['md', 'txt', 'csv', 'tsv', 'json', 'log', 'html', 'htm', 'xml', 'svg', 'py', 'js', 'ts', 'tsx', 'jsx', 'yaml', 'yml', 'sql', 'sh', 'css'].includes(extension)) return 'text';
}

/**
 * One frame for every file and for the source list: a toolbar on top (back or a file icon, the title, the actions and
 * close) and the content scrolling below it. It is a landmark named for what it shows, and Escape closes it.
 */
function Frame({ icon, title, actions, close, closeLabel, back, children, label, takeFocus = true }: {
  icon: LucideIcon;
  title: ReactNode;
  actions?: ReactNode;
  close: () => void;
  closeLabel: string;
  back?: () => void;
  children: ReactNode;
  label: string;
  /** False when the panel opened by itself: the person may be typing, so the focus stays where it is. */
  takeFocus?: boolean;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const frame = useRef<HTMLElement>(null);
  // The person just asked for this panel, so the keyboard goes into it: on its first control, so Escape closes it and
  // Tab walks its content. Closing hands the focus back to what opened it (the chat screen does that).
  useEffect(() => {
    if (takeFocus) frame.current?.querySelector<HTMLElement>('button, a[href]')?.focus({ preventScroll: true });
    // Only when the panel first opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <VStack as="aside" ref={frame} aria-label={label} width="100%" height="100%"
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); close(); } }}>
      <Toolbar label={t('chat.panelBar')} dividers={['bottom']}
        startContent={(
          <HStack gap={2} vAlign="center">
            {back
              ? <IconButton variant="ghost" icon={<Icon icon={ArrowLeft} size="sm" />} label={t('backSources')} onClick={back} />
              : <Icon icon={icon} size="sm" color="secondary" />}
            <Text as="h2" type="label" weight="semibold" maxLines={1}>{title}</Text>
          </HStack>
        )}
        endContent={(
          <>
            {actions}
            <IconButton variant="ghost" icon={<Icon icon={X} size="sm" />} label={closeLabel} onClick={close} />
          </>
        )} />
      <StackItem size="fill" isScrollable aria-label={t('chat.panelContent')}>
        <VStack gap={4} padding={4}>{children}</VStack>
      </StackItem>
    </VStack>
  );
}

export function SourcesPanel({ client, panel, close, open, back, refreshArtifact }: {
  client: Client;
  panel: Panel;
  close: () => void;
  open: (panel: Panel) => void;
  back?: () => void;
  refreshArtifact: (id: string, signal: AbortSignal) => Promise<Artifact | undefined>;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const file = panel.type === 'document' ? panel.id : panel.type === 'artifact' ? panel.file.blob_id : 'sources';
  const entrance = useEntrance<HTMLDivElement>(file);
  let content: ReactNode;
  if (panel.type !== 'sources') {
    const title = panel.type === 'document' ? panel.title : panel.file.name;
    content = (
      <SelectedFile key={file} panel={panel} client={client}
        refreshArtifact={refreshArtifact} close={close} back={back} label={t('chat.artifactLabel', { name: title })} />
    );
  } else {
    content = (
      <Frame icon={BookOpen} title={t('sources')} close={close} closeLabel={t('closePanel')} label={t('sources')}
        actions={<Text type="supporting" color="secondary">{t('sourceCount', { count: panel.citations.length })}</Text>}>
        <SourceList citations={panel.citations} focus={panel.focus} open={open} />
      </Frame>
    );
  }
  return <VStack ref={entrance} height="100%">{content}</VStack>;
}

function SourceList({ citations, focus, open }: { citations: Citation[]; focus?: number; open: (panel: Panel) => void }) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center' });
  }, [focus]);
  return (
    <VStack ref={list}>
      <List hasDividers>
        {citations.map((citation, index) => {
          const url = citation.citation_type === 'web' ? externalUrl(citation.source) : undefined;
          const name = citation.title || (url ? hostOf(url) : t('source'));
          const kind = citation.citation_type === 'document' ? t('chat.sourceType.document') : url ? hostOf(url) : t('source');
          return (
            <ListItem key={`${citation.source ?? 'source'}-${index}`} isSelected={index === focus} align="first-line"
              startContent={<Badge variant="neutral" label={intl.formatNumber(index + 1)} />}
              label={<Text type="label" weight="semibold">{name}</Text>}
              description={(
                <VStack gap={1}>
                  <Text type="supporting" color="secondary">{kind}</Text>
                  {citation.content ? <Text type="body">{citation.content}</Text> : null}
                </VStack>
              )}
              endContent={(
                <>
                  {citation.citation_type === 'document' && citation.source && (
                    <IconButton variant="ghost" size="sm" icon={<Icon icon={FileText} size="sm" />} label={t('openItem', { name })}
                      onClick={() => open({ type: 'document', id: citation.source!, title: name })} />
                  )}
                  {url && (
                    <IconButton variant="ghost" size="sm" icon={<Icon icon={ExternalLink} size="sm" />} label={t('openItem', { name })}
                      onClick={() => void openExternal(url).catch(() => toast({ tone: 'danger', title: t('openFailed') }))} />
                  )}
                </>
              )} />
          );
        })}
      </List>
    </VStack>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <VStack gap={2} role="status" aria-label={label}>
      {[0, 1, 2, 3].map((index) => <Skeleton key={index} index={index} height={16} width={['42%', '86%', '72%', '64%'][index]} />)}
    </VStack>
  );
}

function SelectedFile({ panel, client, refreshArtifact, close, back, label }: {
  panel: Exclude<Panel, { type: 'sources' }>;
  client: Client;
  refreshArtifact: (id: string, signal: AbortSignal) => Promise<Artifact | undefined>;
  close: () => void;
  back?: () => void;
  label: string;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const [issue, setIssue] = useState(false);
  const [extra, setExtra] = useState<string>();
  const { copy, isCopied } = useClipboard({ announce: t('copied') });
  const documentId = panel.type === 'document' ? panel.id : undefined;
  const artifact = panel.type === 'artifact' ? panel.file : undefined;
  const detail = useQuery({
    queryKey: ['chat-preview-document', documentId], enabled: Boolean(documentId),
    queryFn: ({ signal }) => client.document(documentId!, signal),
  });
  const name = artifact?.name ?? detail.data?.original_filename ?? (panel.type === 'document' ? panel.title : '');
  const mime = artifact?.mime ?? detail.data?.content_type ?? '';
  const size = artifact?.size ?? detail.data?.size_bytes ?? 0;
  const known = Boolean(artifact) || detail.isSuccess;
  const kind = known && name ? previewKind(name, mime) : undefined;
  const extension = name.split('.').at(-1)?.toLowerCase() ?? '';

  async function getUrl(signal: AbortSignal, refresh = false): Promise<string> {
    if (documentId) return (await client.documentDownload(documentId, signal)).url;
    if (artifact && !refresh && artifact.url) return artifact.url;
    const fresh = artifact ? await refreshArtifact(artifact.blob_id, signal) : undefined;
    if (fresh?.url) return fresh.url;
    if (artifact?.url) return artifact.url;
    throw new Error('File unavailable');
  }

  async function download() {
    setIssue(false);
    try {
      await openExternal(await getUrl(AbortSignal.timeout(15_000), true));
    } catch {
      setIssue(true);
    }
  }

  const bytes = useQuery({
    queryKey: ['chat-preview-bytes', documentId ?? artifact?.blob_id],
    enabled: Boolean(kind && size <= previewByteLimit),
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      try {
        return await readPreview(await getUrl(signal), signal);
      } catch (error) {
        if (artifact && error instanceof ApiError && [401, 403].includes(error.status)) {
          return readPreview(await getUrl(signal, true), signal);
        }
        throw error;
      }
    },
  });
  const text = useMemo(
    () => kind === 'text' && bytes.data ? new TextDecoder().decode(bytes.data.subarray(0, 320_000)) : undefined,
    [kind, bytes.data],
  );
  const failed = detail.isError || bytes.isError;
  const loading = (Boolean(documentId) && detail.isPending) || (Boolean(kind) && size <= previewByteLimit && bytes.isPending);
  const icon = kind === 'image' ? ImageIcon : kind === 'xlsx' || extension === 'csv' || extension === 'tsv' ? Table2 : FileText;
  const meta = [typeName(name, mime), size ? formatSize(intl, size) : undefined, extra].filter(Boolean).join(' · ');

  return (
    <Frame icon={icon} title={name || t('loading')} close={close} closeLabel={t('chat.closeArtifact')} back={back} label={label}
      takeFocus={!(panel.type === 'artifact' && panel.auto)}
      actions={(
        <>
          {text != null && (
            <Button variant="ghost" size="sm" icon={<Icon icon={isCopied ? Check : Copy} size="sm" />} label={t(isCopied ? 'copied' : 'chat.copy')}
              onClick={() => {
                void copy(text).then((done) => { if (!done) toast({ tone: 'danger', title: t('copyFailed') }); });
              }} />
          )}
          <Button variant="secondary" size="sm" icon={<Icon icon={Download} size="sm" />} label={t('download')} isDisabled={detail.isError} onClick={() => void download()} />
        </>
      )}>
      {name && (
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Badge variant="neutral" label={t('chat.preview.tag')} />
          <Text type="supporting" color="secondary">{meta}</Text>
        </HStack>
      )}
      {issue && <Banner status="error" title={t('downloadFailed')} collapsible={false} />}
      {failed && (
        <Banner status="error" title={t('previewFailed')} collapsible={false}
          endContent={<Button variant="secondary" size="sm" label={t('retry')} onClick={() => void (detail.isError ? detail.refetch() : bytes.refetch())} />} />
      )}
      {loading && <Loading label={t('loading')} />}
      {known && name && !kind && <NoPreview type={typeName(name, mime)} download={() => void download()} />}
      {known && kind && size > previewByteLimit && (
        <NoPreview type={typeName(name, mime)} message={t('previewTooLarge')} download={() => void download()} />
      )}
      {kind && bytes.data && (
        <Suspense fallback={<Loading label={t('loading')} />}>
          <PreviewBody bytes={bytes.data} kind={kind} mime={mime} name={name} text={text} onMeta={setExtra} />
        </Suspense>
      )}
    </Frame>
  );
}

function NoPreview({ type, message, download }: { type: string; message?: string; download: () => void }) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string>) => intl.formatMessage({ id }, values);
  return (
    <EmptyState icon={<Icon icon={FileText} size="lg" />} title={t('chat.preview.none', { type })} description={message ?? t('noPreview')}
      actions={<Button variant="primary" icon={<Icon icon={Download} size="sm" />} label={t('download')} onClick={download} />} />
  );
}

async function readPreview(url: string, signal: AbortSignal) {
  const response = await storageRequest(url, { signal });
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No preview data');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > previewByteLimit) throw new Error('File too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const output = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}
