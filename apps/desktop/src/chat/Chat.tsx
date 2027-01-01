import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { ChatLayout, ChatMessageList, type ChatComposerInputHandle } from '@astryxdesign/core/Chat';
import { Dialog } from '@astryxdesign/core/Dialog';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';
import { LayoutContent } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { useQuery } from '@tanstack/react-query';
import { FolderInput, Keyboard, Pencil, Sparkles, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useIntl } from 'react-intl';
import { useLocation, useNavigate, useNavigationType, useParams } from 'react-router';
import { useStore } from 'zustand';
import type { ChatQuery, Client, DocumentMention, Message } from '../platform/client';
import type { Profile } from '../platform/session';
import { useUntilExited } from '../shell/exit';
import { HistoryDialogs, managementKey, type Management } from '../shell/HistoryDialogs';
import { endPanel, useEntrance } from '../shell/entrance';
import { PageHeader, Screen, useShellFrame } from '../shell/Page';
import { useShell } from '../shell/store';
import { preferredAgent, rememberAgent } from './agentPreference';
import { useAgents } from './agents';
import { Composer, maxMessageLength, type Draft } from './Composer';
import { useIdle, useLingering, useNow, useRunClock } from './live';
import { RunIssue, RunStatus } from './Notices';
import { StoppedRow } from './Reply';
import { conversationKey, isRunning, messagesKey, newChat, projectsKey, type ChatRuns } from './runs';
import { SourcesPanel, type Panel } from './Sources';
import { EditBox, ReplyTurn, UserMessage, type ReplyData } from './Transcript';
import type { Submission } from './uploads';

const emptyDraft: Draft = { text: '' };
const noData: ReplyData = { content: '', blocks: [], artifacts: [], citations: [] };

/** The chat area needs this much width before the sources panel can sit beside it; narrower, the panel opens over everything. */
const inlineRoom = 860;

/** What a screen that docks the chat as its assistant panel passes (Documents). The panel draws its own small header. */
export interface EmbeddedChat {
  conversationId?: string;
  pendingKey: string;
  /** What the screen tells the agent about itself. Sent with every message as a hint; it does not narrow what the agent can search. */
  context: NonNullable<ChatQuery['page_context']>;
  /**
   * The one document the panel is about: it is mentioned in every message and named in the composer chip.
   * A screen that shows a list has none, so the person's own @mentions are the only document mentions and the
   * agent searches the way it always does.
   */
  document?: DocumentMention;
  /** What the composer chip names when there is no single document ("Documents (128)"). Falls back to `context.title`. */
  contextLabel?: string;
  onThread: (id: string) => void;
  /** Shows a close button in the panel header. */
  onClose?: () => void;
  /** Keycaps drawn beside the close button, for a shortcut the host implements (the board shows ⌘J). */
  closeKeys?: string[];
}

type Replay = { message: Message; prompt: string; later: number; retry: boolean };

/** Greeting by the hour: morning until noon, afternoon until six, evening after. */
const greetingKey = (hour: number) => hour < 12 ? 'chat.greeting.morning' : hour < 18 ? 'chat.greeting.afternoon' : 'chat.greeting.evening';

/** The width of an element, kept current while it resizes. */
function useWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    setWidth(element.offsetWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(Math.round(entry.contentRect.width)); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** Stands in for the first turns while a saved conversation loads. */
function LoadingTurns({ label }: { label: string }) {
  return (
    <VStack gap={6} role="status" aria-label={label}>
      <VStack hAlign="end"><Skeleton width="46%" height={56} radius={4} /></VStack>
      <VStack gap={2}>
        <Skeleton width={152} height={24} />
        <Skeleton width="92%" height={16} />
        <Skeleton width="84%" height={16} />
        <Skeleton width="58%" height={16} />
      </VStack>
    </VStack>
  );
}

export function Chat({ client, runs, profile, embedded }: {
  client: Client; runs: ChatRuns; profile: Profile; logOut: () => void; embedded?: EmbeddedChat;
}) {
  const { conversationId } = useParams();
  const id = (embedded ? embedded.conversationId : conversationId) ?? newChat;
  const stateKey = id || (embedded?.pendingKey ?? newChat);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const location = useRef(pathname);
  location.current = pathname;
  const intl = useIntl();
  const t = (message: string, values?: Record<string, string | number>) => intl.formatMessage({ id: message }, values);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => ({
    [newChat]: { text: '', agentId: embedded ? undefined : preferredAgent(profile.id) },
  }));
  const [panels, setPanels] = useState<Panel[]>([]);
  const [editing, setEditing] = useState<string>();
  const [replay, setReplay] = useState<Replay>();
  const [hideFrom, setHideFrom] = useState<number>();
  const [queued, setQueued] = useState<string>();
  const [dismissed, setDismissed] = useState<string>();
  const [manage, setManage] = useState<Management>();
  const [leave, setLeave] = useState<string>();
  const layout = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLElement>(null);
  const input = useRef<ChatComposerInputHandle>(null);
  const opener = useRef<HTMLElement | null>(null);
  const currentDraft = drafts[stateKey] ?? emptyDraft;
  const { agents, chosen: chosenAgent } = useAgents(client, currentDraft.agentId);
  const draft = !embedded && !id && currentDraft.agentId && agents.isSuccess && !chosenAgent
    ? { ...currentDraft, agentId: undefined } : currentDraft;
  const run = useStore(runs.store, (state) => state[stateKey]);
  const running = isRunning(run);
  const selected = useQuery({ queryKey: conversationKey(id), queryFn: () => client.conversation(id), enabled: Boolean(id) });
  const messages = useQuery({
    queryKey: messagesKey(id),
    queryFn: ({ signal }) => client.messages(id, signal),
    enabled: Boolean(id),
  });
  const projects = useQuery({ queryKey: projectsKey, queryFn: client.projects, enabled: !embedded });
  const active = selected.data?.active_run;
  const canSend = Boolean(draft.text.trim()) && draft.text.length <= maxMessageLength && !running && (!id || selected.isSuccess);
  const name = profile.full_name?.trim() || profile.username;
  const agentName = chosenAgent?.name ?? t('chat.defaultAgentName');
  const saved = useMemo(() => messages.data?.filter((item) =>
    item.role === 'user' || item.role === 'assistant' && Boolean(item.content || item.metadata?.contentBlocks?.length || item.metadata?.artifacts?.length),
  ) ?? [], [messages.data]);
  const visible = hideFrom == null ? saved : saved.filter((item) => item.turn_seq < hideFrom);
  const savedPrompt = run?.turn != null && visible.some((item) => item.turn_seq === run.turn && item.role === 'user');
  const savedAnswer = run?.turn != null && visible.some((item) => item.turn_seq === run.turn && item.role === 'assistant');
  const panel = panels.at(-1);
  const { shown: shownPanel } = useLingering(panel, 320);
  const { shown: shownReplay } = useLingering(replay, 200);
  const { shown: shownLeave } = useLingering(leave, 200);
  const { seconds, replied } = useRunClock(running, stateKey);
  const idle = useIdle(running && run?.status === 'streaming', `${run?.answer.length}|${run?.trace?.length}|${run?.contentBlocks?.length}|${run?.artifacts?.length}`);
  const now = useNow(60_000);
  const showWelcome = !id && !run?.prompt;
  const hero = showWelcome && !embedded;

  // Where the sources panel goes. A wide window docks it as the frame's own plane beside the main one; a window that is
  // narrower keeps it beside the chat when there is room for both, and otherwise it opens over everything.
  const { aside } = useShellFrame();
  const asideHost = !embedded && aside.fits ? aside.host : null;
  const setAsideOpen = aside.setOpen;
  const panelOpen = Boolean(panel);
  useEffect(() => {
    if (!asideHost) return undefined;
    setAsideOpen(panelOpen);
    return () => setAsideOpen(false);
  }, [asideHost, panelOpen, setAsideOpen]);
  const width = useWidth(row);
  const beside = !embedded && !asideHost && width >= inlineRoom;
  const over = Boolean(panel) && !asideHost && !beside;
  const overPresent = useUntilExited(over, 300);
  const split = useResizable({ defaultSize: 400, minSize: 320, maxSize: 640, autoSaveId: 'chat-panel' });

  // A conversation keeps its view (and where it is scrolled to) for as long as it is the same one. A new chat that
  // becomes a saved conversation on its first message is the same one, so the view is not rebuilt for that.
  const [view, setView] = useState({ id, epoch: 0 });
  if (view.id !== id) setView({ id, epoch: view.id === newChat ? view.epoch : view.epoch + 1 });
  // A new chat's address is replaced once it has an id: the same conversation, so nothing moves.
  const entrance = useEntrance<HTMLDivElement>(id, useNavigationType() !== 'REPLACE');

  useEffect(() => {
    if (embedded || id) return;
    const params = new URLSearchParams(search);
    const agent = params.get('agent');
    const project = params.get('project');
    if (agent || project) {
      setDrafts((current) => ({ ...current, [newChat]: {
        ...(current[newChat] ?? emptyDraft), ...(agent ? { agentId: agent } : {}), ...(project ? { projectId: project } : {}),
      } }));
    }
  }, [search, embedded, id]);

  // Only remember an explicit Chat with link once the account can access that agent.
  useEffect(() => {
    if (embedded || id || !chosenAgent) return;
    const params = new URLSearchParams(search);
    if (params.get('agent') !== chosenAgent.id) return;
    rememberAgent(profile.id, chosenAgent.id);
    // Reloading or revisiting this URL must not undo a later picker change.
    params.delete('agent');
    navigate({ search: params.toString() }, { replace: true });
  }, [embedded, id, search, chosenAgent, profile.id, navigate]);

  useEffect(() => {
    if (id && active) runs.attach(id, active);
  }, [id, active, runs]);

  const setNewItem = useShell((state) => state.setNewItem);
  useEffect(() => {
    if (embedded) return undefined;
    setNewItem(() => {
      if (id) { if (running) setLeave('/chat'); else navigate('/chat'); }
      else input.current?.focus();
    });
    return () => setNewItem(undefined);
  }, [embedded, id, navigate, running, setNewItem]);

  // HashRouter has no navigation blocker. While a reply runs, the shell asks through the store's leave guard
  // (sidebar buttons, palette, shortcuts) and in-app links are caught on the way, so the person confirms first.
  // Leaving does not stop the reply: `runs` keeps it going and the sidebar marks the chat "Replying".
  const here = pathname + search;
  const setLeaveGuard = useShell((state) => state.setLeaveGuard);
  useEffect(() => {
    if (embedded || !running) return undefined;
    const ask = (to: string) => {
      if (to === pathname || to === here) return false;
      setLeave(to);
      return true;
    };
    function catchLink(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const href = (event.target as Element | null)?.closest?.('a[href]')?.getAttribute('href');
      if (!href?.startsWith('#/') || !ask(href.slice(1))) return;
      event.preventDefault();
      event.stopPropagation();
    }
    setLeaveGuard(ask);
    document.addEventListener('click', catchLink, true);
    return () => {
      setLeaveGuard(undefined);
      document.removeEventListener('click', catchLink, true);
    };
  }, [embedded, here, pathname, running, setLeaveGuard]);

  /** The layout follows a growing reply by itself while the reader is at the end. After a send it is brought there, even from further up. */
  const toEnd = useCallback(() => {
    requestAnimationFrame(() => {
      const view = layout.current;
      if (view) view.scrollTo({ top: view.scrollHeight });
    });
  }, []);

  useEffect(() => {
    setPanels([]);
    setEditing(undefined);
    setReplay(undefined);
    setLeave(undefined);
    setHideFrom(undefined);
  }, [id]);

  useEffect(() => {
    if (run?.status !== 'error' || run.turn != null || !run.prompt) return;
    const prompt = run.prompt;
    setDrafts((current) => {
      const existing = current[stateKey] ?? emptyDraft;
      if (existing.text) return current;
      return { ...current, [stateKey]: { ...existing, ...run.submission, text: prompt } };
    });
  }, [stateKey, run]);

  // A replay hides what it will delete until the server has done it.
  useEffect(() => {
    if (hideFrom != null && (run?.turn != null || !running)) setHideFrom(undefined);
  }, [hideFrom, run?.turn, running]);

  function updateDraft(patch: Partial<Draft>, key = stateKey) {
    const picking = !embedded && 'agentId' in patch;
    if (picking) rememberAgent(profile.id, patch.agentId);
    setDrafts((current) => {
      const next = { ...current, [key]: { ...(current[key] ?? emptyDraft), ...patch } };
      if (picking && key !== newChat) next[newChat] = { ...current[newChat], agentId: patch.agentId };
      return next;
    });
  }

  function contextualize(submission: Submission): Submission {
    if (!embedded) return submission;
    const { document } = embedded;
    return {
      ...submission,
      pageContext: embedded.context,
      // Without a document the person's own mentions go as they are: nothing is added on their behalf.
      mentions: document
        ? [...(submission.mentions ?? []).filter((item) => item.document_id !== document.document_id), document]
        : submission.mentions,
    };
  }

  function submit(given?: string) {
    if (!canSend) return;
    const text = (given ?? draft.text).trim();
    if (!text) return;
    updateDraft({ text: '', files: [], mentions: [] });
    setQueued(undefined);
    toEnd();
    const from = location.current;
    runs.send(id, text, (next) => {
      setDrafts((current) => current[next] ? current : { ...current, [next]: { text: '', agentId: draft.agentId } });
      if (embedded) embedded.onThread(next);
      else if (location.current === from) navigate(`/chat/${next}`, { replace: true });
    }, contextualize(draft), stateKey);
  }

  // A draft written while the reply runs sends by itself once the reply ends well.
  useEffect(() => {
    if (queued !== stateKey || running) return;
    setQueued(undefined);
    if (run?.status === 'complete' && !run.stopped && draft.text.trim()) submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, running, stateKey]);

  function openPanel(next: Panel) {
    // Closing the panel returns focus to what opened it. A panel that opened by itself never took the focus.
    const auto = next.type === 'artifact' && next.auto;
    if (!panel && !auto && document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    setPanels(next.type === 'sources' ? [next] : (current) => current[0]?.type === 'sources' ? [current[0], next] : [next]);
  }

  function closePanels() {
    setPanels([]);
    const target = opener.current;
    opener.current = null;
    if (target) requestAnimationFrame(() => { if (target.isConnected) target.focus({ preventScroll: true }); });
  }

  function continueReply() {
    runs.send(id, t('continuePrompt'), () => undefined, contextualize({ agentId: draft.agentId }));
    toEnd();
  }

  /** Messages a replay from `message` deletes: everything after its turn, and for an edit its own reply too. */
  function laterThan(message: Message, retry: boolean) {
    const after = visible.filter((item) => item.turn_seq > message.turn_seq).length;
    const own = !retry && visible.some((item) => item.role === 'assistant' && item.turn_seq === message.turn_seq) ? 1 : 0;
    return after + own;
  }

  function applyReplay(message: Message, prompt: string) {
    setHideFrom(message.turn_seq);
    runs.replay(id, prompt, message.turn_seq, contextualize({ agentId: draft.agentId }), message.mentioned_document_ids ?? []);
    setEditing(undefined);
    setReplay(undefined);
    toEnd();
  }

  function requestReplay(message: Message, prompt: string, retry: boolean) {
    const later = laterThan(message, retry);
    if (later === 0) applyReplay(message, prompt);
    else setReplay({ message, prompt, later, retry });
  }

  const latest = visible.at(-1);
  const activity = run?.stopRequested && running ? 'stopping' : running ? run?.status : run?.stopped && !savedAnswer ? 'stopped' : undefined;
  const canReconnect = !running && run?.issue === 'interrupted' && Boolean(active);
  const liveData: ReplyData = run ? {
    content: run.answer,
    blocks: run.contentBlocks ?? [],
    artifacts: run.artifacts ?? [],
    citations: run.citations ?? [],
    trace: run.contentBlocks?.length ? undefined : run.trace,
  } : noData;
  const hasLiveContent = Boolean(run && (run.answer || run.trace?.length || run.artifacts?.length || run.citations?.length));
  const preTurnIssue = Boolean(run?.issue && run.turn == null);
  const issueKey = `${stateKey}|${run?.prompt}|${run?.issue}|${run?.turn}`;
  const issueShown = Boolean(run?.issue) && dismissed !== issueKey;
  const livePrompt = run?.prompt && !savedPrompt && run.issue !== 'replay_failed' ? run.prompt : undefined;
  const liveReply = Boolean(run && !savedAnswer && !preTurnIssue && (hasLiveContent || running || activity === 'stopped' || issueShown || run.stopFailed));
  /** Files that could not be prepared leave the draft, so the message can be sent without them. */
  function removeFailedFiles() {
    updateDraft({ files: (draft.files ?? []).filter((file) => file.state !== 'failed') });
    setDismissed(issueKey);
  }
  const preTurnNotice = run && preTurnIssue && issueShown ? (
    <RunIssue run={run} edit={() => input.current?.focus()} removeFile={removeFailedFiles} dismiss={() => setDismissed(issueKey)} />
  ) : undefined;
  const promptOfRun = run?.turn != null ? visible.find((item) => item.role === 'user' && item.turn_seq === run.turn) : undefined;
  const retryRun = promptOfRun && promptOfRun.turn_seq > 0 ? () => requestReplay(promptOfRun, promptOfRun.content, true) : undefined;
  const currentFile = panel?.type === 'artifact' ? panel.file.blob_id : undefined;

  // A file the agent writes during a live reply opens by itself, the newest one, when the panel can sit beside the chat
  // (a sheet over the chat would hide the reply as it streams). Files already there when the chat is shown, an old
  // reply's, stay closed until clicked; so does a file the person closed.
  const liveFiles = run?.artifacts ?? [];
  const liveFileIds = liveFiles.map((file) => file.blob_id).join('|');
  const seenFiles = useRef<{ key: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    const seen = seenFiles.current;
    if (!seen || seen.key !== stateKey) {
      // A finished run's files are old news. A running one's are not: a new chat takes its id while its reply streams.
      seenFiles.current = { key: stateKey, ids: new Set(running ? [] : liveFiles.map((file) => file.blob_id)) };
      if (!running) return;
    }
    const current = seenFiles.current!;
    const fresh = liveFiles.filter((file) => !current.ids.has(file.blob_id));
    for (const file of fresh) current.ids.add(file.blob_id);
    const newest = fresh.at(-1);
    if (newest && running && !embedded && (asideHost || beside)) openPanel({ type: 'artifact', file: newest, auto: true });
    // Only new files matter; the rest is read when they arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey, liveFileIds, running]);
  const sourcesPanel = (shown: Panel) => (
    <SourcesPanel panel={shown} client={client} open={openPanel} close={closePanels}
      back={panels.length > 1 ? () => setPanels((current) => current.slice(0, -1)) : undefined}
      refreshArtifact={async (blobId, signal) => (await client.messages(id, signal))
        .flatMap((item) => item.metadata?.artifacts ?? []).find((file) => file.blob_id === blobId)} />
  );
  const wasHero = useRef(hero);
  const focusDock = wasHero.current && !hero;
  useEffect(() => { wasHero.current = hero; }, [hero]);

  const thread = selected.data;
  const menu: DropdownMenuOption[] = [
    ...(id && thread ? [
      { label: t('renameChatTitle'), icon: <Icon icon={Pencil} size="sm" />, onClick: () => setManage({ action: 'renameChat', thread }) },
      { label: t('moveChat'), icon: <Icon icon={FolderInput} size="sm" />, onClick: () => setManage({ action: 'moveChat', thread }) },
      { label: t('deleteChatAction'), icon: <Icon icon={Trash2} size="sm" />, variant: 'destructive' as const, onClick: () => setManage({ action: 'deleteChat', thread }) },
      { type: 'divider' as const },
    ] : []),
    { label: t('keyboardShortcuts'), icon: <Icon icon={Keyboard} size="sm" />, onClick: () => useShell.getState().setShortcutsOpen(true) },
  ];

  const note = running ? `${t('chat.working')} · ${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`
    : replied != null && run?.status === 'complete' && !run.stopped ? t('chat.repliedIn', { seconds: replied }) : undefined;

  const description = chosenAgent?.description?.trim();
  const composer = (variant: 'hero' | 'dock') => (
    <Composer key={stateKey} client={client} draft={draft} update={updateDraft} canSend={canSend} running={running} run={run}
      submit={submit} stop={() => runs.stop(stateKey)} projects={projects.data ?? []} isNew={!id && !embedded}
      reservedMentions={embedded?.document ? 1 : 0} variant={variant} agentName={agentName} embedded={Boolean(embedded)}
      handleRef={input}
      pageContext={embedded ? t('chat.context.page', { title: embedded.document?.document_name ?? embedded.contextLabel ?? embedded.context.title }) : undefined}
      autoFocus={variant === 'hero' || focusDock}
      placeholder={t(embedded ? (embedded.document ? 'chat.placeholder.document' : 'chat.placeholder.page')
        : variant === 'hero' ? 'chat.placeholder.new' : 'chat.placeholder.reply', { agent: agentName })}
      hint={variant === 'hero' && description ? (
        <Text type="supporting" color="secondary"><Text as="span" type="inherit" weight="semibold" color="primary">{agentName}</Text> {description}</Text>
      ) : undefined}
      queued={queued === stateKey} queue={() => { if (draft.text.trim()) setQueued(stateKey); }} />
  );

  const dateLocale = intl.locale.startsWith('en') ? 'en-GB' : intl.locale;
  const dateLine = t('chat.dateLine', {
    date: new Intl.DateTimeFormat(dateLocale, { weekday: 'long', day: 'numeric', month: 'long' }).format(now),
    time: new Intl.DateTimeFormat(dateLocale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(now),
  });

  const welcome = embedded ? (
    <VStack gap={2} hAlign="center" padding={4}>
      <Icon icon={Sparkles} size="lg" color="accent" />
      <Heading level={3} maxLines={2}>{embedded.context.title}</Heading>
      <Text color="secondary">{t(embedded.document ? 'askAboutDocument' : 'chat.askAboutPage')}</Text>
    </VStack>
  ) : (
    <VStack isScrollable height="100%" padding={6}>
      <VStack vAlign="center" hAlign="center" minHeight="100%">
        <VStack gap={8} width="100%" maxWidth={720}>
          <VStack gap={2}>
            <HStack gap={2} vAlign="center">
              <Icon icon={Sparkles} size="md" color="accent" />
              <Text type="supporting" color="secondary">{dateLine}</Text>
            </HStack>
            <Heading level={2} type="display-2">{t(greetingKey(now.getHours()), { name: name.split(/\s+/)[0] ?? name })}</Heading>
            <Text type="large" color="secondary">{t('welcomePrompt')}</Text>
          </VStack>
          {composer('hero')}
        </VStack>
      </VStack>
    </VStack>
  );

  const transcript = (
    <VStack as="section" aria-label={t('chat.transcript')}>
      <ChatMessageList isStreaming={running}>
        {id && messages.isPending && <LoadingTurns label={t('chat.loadingConversation')} />}
        {id && (messages.isError || selected.isError) && (
          <Banner status="error" title={t('loadMessages')} collapsible={false}
            endContent={<Button variant="secondary" size="sm" label={t('retry')} onClick={() => { void messages.refetch(); void selected.refetch(); }} />} />
        )}
        {visible.map((item) => {
          if (item.role === 'user') {
            const canReplay = !running && item.turn_seq > 0;
            if (editing === item.id) {
              return (
                <EditBox key={item.id} initial={item.content} later={laterThan(item, false)} onCancel={() => setEditing(undefined)}
                  onSave={(prompt) => requestReplay(item, prompt, false)} />
              );
            }
            return <UserMessage key={item.id} message={item} client={client} open={openPanel}
              edit={canReplay ? () => setEditing(item.id) : undefined} />;
          }
          const prompt = !running ? visible.find((entry) => entry.role === 'user' && entry.turn_seq === item.turn_seq) : undefined;
          const canReplay = prompt && prompt.turn_seq > 0;
          const stopped = Boolean(item.metadata?.stopReason);
          return (
            <ReplyTurn key={item.id} agent={agentName} current={currentFile} open={openPanel}
              data={{
                content: item.content, blocks: item.metadata?.contentBlocks ?? [], artifacts: item.metadata?.artifacts ?? [],
                citations: item.citations ?? [],
              }}
              after={stopped && !running ? (
                <StoppedRow resume={item === latest ? continueReply : undefined}
                  regenerate={canReplay ? () => requestReplay(prompt, prompt.content, true) : undefined} />
              ) : undefined}
              actions={running ? undefined : {
                // A stopped reply already offers Regenerate in its own row.
                retry: canReplay && !stopped ? () => requestReplay(prompt, prompt.content, true) : undefined,
                edit: canReplay ? () => setEditing(prompt.id) : undefined,
              }} />
          );
        })}
        {livePrompt ? (
          <UserMessage key="live-user" message={{ content: livePrompt }} client={client} open={openPanel}
            pending={{ files: run?.submission?.files ?? [], mentions: run?.submission?.mentions ?? [] }} notice={preTurnNotice} />
        ) : preTurnNotice}
        {run && liveReply && (
          <ReplyTurn key="live-reply" agent={agentName} data={liveData} open={openPanel} current={currentFile} streaming={running}
            status={running ? <RunStatus run={run} seconds={seconds} idle={idle} /> : undefined}
            after={(
              <>
                {activity === 'stopped' && <StoppedRow regenerate={retryRun} />}
                {run.stopFailed && <Banner status="warning" title={t('stopFailed')} collapsible={false} />}
                {issueShown && (
                  <RunIssue run={run} elapsed={replied} retry={run.issue === 'failed' ? retryRun : undefined}
                    reconnect={canReconnect ? () => runs.reconnect(id, active ?? null) : undefined}
                    refresh={() => { void messages.refetch(); void selected.refetch(); }}
                    dismiss={() => setDismissed(issueKey)} />
                )}
              </>
            )} />
        )}
      </ChatMessageList>
    </VStack>
  );

  const conversation = (
    <ChatLayout key={view.epoch} ref={layout} density={embedded ? 'compact' : 'spacious'} composer={composer('dock')}
      emptyState={showWelcome ? welcome : undefined}>
      {showWelcome ? null : transcript}
    </ChatLayout>
  );

  const column = hero ? welcome : <VStack height="100%">{conversation}</VStack>;

  const dialogs = (
    <>
      {shownLeave && (
        <AlertDialog isOpen={Boolean(leave)} onOpenChange={(open) => { if (!open) setLeave(undefined); }}
          title={t('chat.leave.title')} description={t('chat.leave.body')} width={384}
          actionLabel={t('chat.leave.confirm')} actionVariant="primary" cancelLabel={t('chat.leave.stay')}
          onAction={() => { setLeave(undefined); navigate(shownLeave); }} />
      )}
      {shownReplay && (
        <AlertDialog isOpen={Boolean(replay)} onOpenChange={(open) => { if (!open) setReplay(undefined); }}
          title={t(shownReplay.retry ? 'chat.retry.title' : 'chat.edit.title')}
          description={t('chat.edit.body', { count: shownReplay.later })} width={384}
          actionLabel={t(shownReplay.retry ? 'chat.retry.confirm' : 'chat.edit.confirm', { count: shownReplay.later })}
          cancelLabel={t('cancel')} onAction={() => applyReplay(shownReplay.message, shownReplay.prompt)} />
      )}
      {manage && thread && (
        <HistoryDialogs key={managementKey(manage)} client={client} runs={runs} action={manage} selected={id}
          close={() => setManage((shown) => (shown === manage ? undefined : shown))} />
      )}
      {asideHost && panel && createPortal(<VStack ref={endPanel} height="100%">{sourcesPanel(panel)}</VStack>, asideHost)}
      {overPresent && shownPanel && (
        <Dialog variant="fullscreen" isOpen={over} onOpenChange={(open) => { if (!open) closePanels(); }} aria-label={t('sources')} padding={0}>
          {sourcesPanel(shownPanel)}
        </Dialog>
      )}
    </>
  );

  if (embedded) {
    return (
      <>
        <VStack height="100%" width="100%">
          <Toolbar label={t('chat.panelBar')} dividers={['bottom']}
            startContent={<Text as="h2" type="label" weight="semibold" maxLines={1}>{t('assistant')}</Text>}
            endContent={(
              <>
                {id && <Link href={`/chat/${id}`}>{t('openChat')}</Link>}
                {embedded.closeKeys && <Kbd keys={embedded.closeKeys.join('+')} />}
                {embedded.onClose && (
                  <IconButton variant="ghost" size="sm" label={t('chat.closeAssistant')} icon={<Icon icon={X} size="sm" />} onClick={embedded.onClose} />
                )}
              </>
            )} />
          <StackItem size="fill">{column}</StackItem>
        </VStack>
        {dialogs}
      </>
    );
  }

  return (
    <>
      <Screen
        header={(
          <PageHeader title={selected.data?.title || (id ? t('chat.untitled') : t('newChat'))}
            crumbs={[{ label: t('chats'), to: '/chat' }]} note={note}>
            <MoreMenu label={t('chat.moreConversationActions')} items={menu} alignment="end" />
          </PageHeader>
        )}
        content={(
          <LayoutContent padding={0} isScrollable={false}>
            <HStack ref={row} height="100%">
              <StackItem size="fill" ref={entrance}>{column}</StackItem>
              {beside && panel && (
                <>
                  <ResizeHandle direction="horizontal" resizable={split.props} isReversed hasDivider pillPlacement="start"
                    label={t('chat.resizePanel')} />
                  <Card ref={endPanel} variant="transparent" padding={0} height="100%" width={split.size} maxWidth="60%">
                    {sourcesPanel(panel)}
                  </Card>
                </>
              )}
            </HStack>
          </LayoutContent>
        )} />
      {dialogs}
    </>
  );
}
