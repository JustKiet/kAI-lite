import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useHotkeys } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Layout, LayoutContent, LayoutHeader, LayoutPanel } from '@astryxdesign/core/Layout';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleX, Download, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Chat } from '../chat/Chat';
import type { ChatRuns } from '../chat/runs';
import { openExternal } from '../chat/Sources';
import { mention as mentionOf } from '../chat/uploads';
import type { Client, DocumentMention } from '../platform/client';
import type { WorkspaceIdentity } from '../platform/session';
import { modKey } from '../shell/preferences';
import { PageHeader, Screen } from '../shell/Page';
import { useUntilExited } from '../shell/exit';
import { toast } from '../shell/toast';
import { Appear } from '../shell/Appear';
import { Chunks, chunksKey } from './Chunks';
import { AssistantDrawer, AssistantPanel, assistantKeys, overlayOpen, useAssistantDock } from './dock';
import { Facts } from './Facts';
import { Pages } from './Pages';
import { ScopeLabel, StatusChip, useScopeLabel } from './parts';
import { clip, failureOf, isProcessing, isReady, libraryKey, mentionText, readsAsMarkdown, stageOf, titleOf, type DocumentRecord } from './records';
import { Summary } from './Summary';
import { useText } from './text';

type Section = 'summary' | 'pages' | 'chunks';
type Props = {
  client: Client;
  runs: ChatRuns;
  identity: WorkspaceIdentity;
  logOut: () => void;
  id: string;
  /** The assistant conversation this document already has in this session. */
  thread?: string;
  setThread: (id: string, thread: string) => void;
};

/** Where ← and → already mean something: text fields, the tab list, a slider or handle, an open dialog, the assistant panel. */
const typing = 'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="tablist"], [role="separator"], [role="dialog"], [role="alertdialog"], dialog, [data-assistant]';
/** The one panel that is on screen: the tabs point at it. */
const panel = 'document-panel';

export function DocumentView({ client, runs, identity, logOut, id, thread, setThread }: Props) {
  const t = useText();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [section, setSection] = useState<Section>('summary');
  const [page, setPage] = useState(1);
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  // Below 860 px the facts go inline under the summary and the assistant floats over the page.
  const dock = useAssistantDock();
  const { open: assistant, toggle, narrow } = dock;

  const detail = useQuery({
    queryKey: [...libraryKey, 'detail', id],
    queryFn: ({ signal }) => client.document(id, signal) as Promise<DocumentRecord>,
    refetchInterval: (query) => isProcessing(query.state.data?.status) ? 2500 : false,
  });
  const item = detail.data;
  const title = item ? titleOf(item) : '';
  const ready = Boolean(item && isReady(item));
  // A refresh that fails while the document is on screen keeps what was already loaded.
  const unavailable = detail.isError && !item;
  const total = Math.max(1, item?.total_pages ?? 1);
  const current = Math.min(page, total);

  const pageQuery = useQuery({
    queryKey: [...libraryKey, id, 'page', current],
    enabled: ready && section === 'pages',
    queryFn: () => client.documentPage(id, current),
    placeholderData: keepPreviousData,
  });
  const chunkQuery = useQuery({
    queryKey: chunksKey(id),
    enabled: ready && section === 'chunks',
    queryFn: () => client.documentChunks(id),
  });
  const scopeLabel = useScopeLabel(client, identity, item ? [item] : []);

  const download = useMutation({
    mutationFn: () => client.documentDownload(id).then(({ url }) => openExternal(url)),
    onError: () => toast({ tone: 'danger', title: t('downloadFailed') }),
  });

  // The assistant opens from a button or ⌘J and closes from its own X or ⌘J; focus goes back to where it started.
  // The shortcut stays quiet under a dialog (the delete confirmation, the upload dialog, ⌘K).
  useHotkeys([{
    keys: assistantKeys,
    allowInInputs: true,
    isDisabled: !(ready && !deleting),
    onPress: () => { if (!overlayOpen()) toggle(!assistant); },
  }]);

  // ← and → turn pages unless the key already means something to the thing in focus.
  useEffect(() => {
    if (!ready || section !== 'pages') return;
    function turn(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if ((event.target as HTMLElement | null)?.closest?.(typing)) return;
      event.preventDefault();
      setPage((now) => Math.min(total, Math.max(1, now + (event.key === 'ArrowRight' ? 1 : -1))));
    }
    window.addEventListener('keydown', turn);
    return () => window.removeEventListener('keydown', turn);
  }, [ready, section, total]);

  async function remove() {
    setRemoving(true);
    setRemoveFailed(false);
    try {
      await client.deleteDocument(id);
      // Refresh the list, but not this document's own queries: they would only come back 404 while it is still on screen.
      await cache.invalidateQueries({ queryKey: libraryKey, predicate: (query) => !query.queryKey.includes(id) });
      navigate('/documents', { replace: true });
    } catch {
      setRemoveFailed(true);
      setRemoving(false);
    }
  }

  const onPage = section === 'pages' && pageQuery.isSuccess && !pageQuery.isPlaceholderData;
  const mention = item ? mentionText(title, section === 'pages' ? current : undefined) : '';
  const facts = item && (
    <Facts item={item} title={title} mine={item.owner_user_id === identity.profile.id}
      mentionable={ready} page={section === 'pages' ? current : undefined}
      chunkCount={chunkQuery.data?.chunks.length ?? item.ingestion?.chunk_count ?? undefined} />
  );

  const dockContent = item && dock.docked && (() => {
    const summary = (section === 'pages' ? pageQuery.data?.pages?.[0]?.content : item.summary) ?? item.summary ?? '';
    const document: DocumentMention = onPage
      ? { ...mentionOf(item.id, title), mention_type: 'page', page_number: current }
      : mentionOf(item.id, title);
    return (
      <Chat client={client} runs={runs} profile={identity.profile} logOut={logOut}
        embedded={{
          conversationId: thread,
          pendingKey: `document:${item.id}`,
          context: {
            pathname: `/documents/${item.id}`,
            type: 'document',
            title: clip(title, 200),
            summary: clip(summary, 4000),
            data: { document_id: item.id, ...(onPage ? { page_number: current } : {}) },
          },
          document,
          onThread: (next) => setThread(item.id, next),
          onClose: () => toggle(false),
          closeKeys: [modKey, 'J'],
        }} />
    );
  })();

  const failure = item?.ingestion?.status === 'FAILED' || item?.status === 'FAILED';
  const tabCounts = { pages: item?.total_pages || undefined, chunks: chunkQuery.data?.chunks.length ?? item?.ingestion?.chunk_count ?? undefined };

  let content;
  if (detail.isPending) {
    content = (
      <LayoutContent padding={6}>
        <VStack gap={3} role="status" aria-busy="true" aria-label={t('loading')} maxWidth={760}>
          <Skeleton width="42%" height={16} />
          <Skeleton width="88%" height={12} index={1} />
          <Skeleton width="76%" height={12} index={2} />
          <Skeleton width="58%" height={12} index={3} />
        </VStack>
      </LayoutContent>
    );
  } else if (unavailable || !item) {
    content = (
      <LayoutContent padding={6}>
        <VStack role="alert">
          <EmptyState headingLevel={2} icon={<Icon icon={CircleAlert} size="lg" />} title={t('documentUnavailable')}
            actions={(
              <HStack gap={2}>
                <Button label={t('doc.backToList')} variant="secondary" href="/documents" />
                <Button label={t('retry')} variant="primary" onClick={() => void detail.refetch()} />
              </HStack>
            )} />
        </VStack>
      </LayoutContent>
    );
  } else if (!ready) {
    content = (
      <LayoutContent padding={6}>
        {failure ? (
          <VStack role="alert">
            <EmptyState headingLevel={2} icon={<Icon icon={CircleX} size="lg" color="error" />} title={t('doc.failed.title')}
              description={t(`doc.err.${failureOf(item.ingestion?.error)}`)} />
          </VStack>
        ) : (
          <VStack role="status">
            <EmptyState headingLevel={2} icon={<Spinner size="lg" />} title={t('doc.processing.title')} description={t('doc.processing.text')} />
          </VStack>
        )}
      </LayoutContent>
    );
  } else {
    const inline = narrow ? facts : undefined;
    const label = t(`documentTab_${section}`);
    content = (
      <Layout
        header={(
          <LayoutHeader hasDivider padding={3} paddingBlockEnd={0}>
            <HStack gap={3} vAlign="center" paddingInline={3}>
              <StackItem size="fill">
                <TabList role="tablist" aria-label={t('doc.tabs')} value={section} onChange={(next) => setSection(next as Section)}>
                  <Tab value="summary" label={t('documentTab_summary')} panelId={panel} />
                  <Tab value="pages" label={t('documentTab_pages')} panelId={panel}
                    endContent={tabCounts.pages ? <Badge label={tabCounts.pages} /> : undefined} />
                  <Tab value="chunks" label={t('documentTab_chunks')} panelId={panel}
                    endContent={tabCounts.chunks != null ? <Badge label={tabCounts.chunks} /> : undefined} />
                </TabList>
              </StackItem>
              {/* The summary has its own button. */}
              <Appear shown={!assistant && section !== 'summary'}>
                <Button ref={section === 'summary' ? undefined : dock.opener} label={t('openAssistant')} variant="secondary" size="sm"
                  endContent={<Kbd keys={assistantKeys} />} onClick={() => toggle(true)} />
              </Appear>
            </HStack>
          </LayoutHeader>
        )}
        content={section === 'pages' ? (
          <Pages id={panel} label={label} total={total} page={current} setPage={(next) => setPage(Math.min(total, Math.max(1, next)))}
            query={pageQuery} markdown={readsAsMarkdown(item)} mention={mention} stale={pageQuery.isPlaceholderData} />
        ) : (
          <LayoutContent id={panel} role="tabpanel" aria-label={label} padding={6}>
            {section === 'summary'
              ? <Summary item={item} askAbout={() => toggle(true)} asking={assistant} opener={dock.opener} after={inline} />
              : <Chunks client={client} item={item} query={chunkQuery} />}
          </LayoutContent>
        )}
      />
    );
  }

  return (
    <>
      <Screen
        ref={dock.screen}
        header={(
          <PageHeader
            crumbs={unavailable ? undefined : [{ label: t('workspaceDocuments'), to: '/documents' }]}
            title={unavailable ? t('workspaceDocuments') : item ? title : <Skeleton width={184} height={16} />}
            extra={item && (
              <HStack gap={4} vAlign="center">
                <StatusChip stage={stageOf(item.status)} />
                <ScopeLabel type={item.scope_type} label={scopeLabel(item)} isBody />
              </HStack>
            )}>
            {item && (
              <>
                <Button label={t('download')} variant="secondary" icon={<Icon icon={Download} />} isLoading={download.isPending}
                  onClick={() => download.mutate()} />
                {item.can_manage && (
                  <Button label={t('doc.delete')} aria-label={t('deleteDocument')} variant="secondary" icon={<Icon icon={Trash2} color="error" />}
                    onClick={() => setDeleting(true)} />
                )}
              </>
            )}
          </PageHeader>
        )}
        content={content}
        end={narrow ? undefined : (
          <>
            {/* The facts rail gives way to the assistant in the same frame the assistant takes its place, so nothing slides
                across the page; the assistant's content fades in where the rail was. */}
            {item && !assistant && (
              <LayoutPanel width={304} hasDivider padding={6} isScrollable role="complementary" label={t('doc.facts')}>
                {facts}
              </LayoutPanel>
            )}
            {ready && <AssistantPanel dock={dock}>{dockContent}</AssistantPanel>}
          </>
        )}
      />
      {narrow && ready && <AssistantDrawer dock={dock}>{dockContent}</AssistantDrawer>}
      {item && (
        <DeleteDialog
          isOpen={deleting}
          name={title}
          pending={removing}
          failed={removeFailed}
          onClose={() => { if (!removing) { setDeleting(false); setRemoveFailed(false); } }}
          remove={() => void remove()}
        />
      )}
    </>
  );
}

/** Deleting asks first, names the document, and says what goes with it. A failure is shown in place of the question's second line. */
function DeleteDialog({ isOpen, name, pending, failed, onClose, remove }: {
  isOpen: boolean; name: string; pending: boolean; failed: boolean; onClose: () => void; remove: () => void;
}) {
  const t = useText();
  // Astryx keeps a closed dialog's content in the page, so this one exists only while it is open (and leaving).
  const present = useUntilExited(isOpen, 240);
  if (!present) return null;
  return (
    <AlertDialog
      isOpen={isOpen}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={t('workspaceConfirmDelete', { name })}
      description={failed ? t('updateFailed') : t('doc.delete.body')}
      cancelLabel={t('cancel')}
      actionLabel={t('deleteDocument')}
      isActionLoading={pending}
      onAction={remove}
    />
  );
}
