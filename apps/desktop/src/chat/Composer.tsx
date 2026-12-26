import { Button } from '@astryxdesign/core/Button';
import {
  ChatComposer, ChatComposerDrawer, ChatComposerInput, ChatSendButton,
  type ChatComposerInputHandle, type ChatComposerTrigger,
} from '@astryxdesign/core/Chat';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import type { SearchableItem, SearchSource } from '@astryxdesign/core/Typeahead';
import { AtSign, Check, CircleAlert, FileText, LoaderCircle, Paperclip, Plus, Square, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useIntl } from 'react-intl';
import type { Client, DocumentItem, Project } from '../platform/client';
import { toast } from '../shell/toast';
import { AgentPicker, ProjectPicker } from './agents';
import type { Run } from './runs';
import { runSuggestion, Suggestions, suggestionCount, type SuggestionHandlers } from './Suggestions';
import { maxFileBytes, maxMentions, mention, type Attachment, type Submission } from './uploads';

export interface Draft extends Submission { text: string }

/** The most characters one message can carry, as the model service accepts it. */
export const maxMessageLength = 10_000;

let nextFileId = 0;

/** What the list of documents says when it has nothing to show. */
function MentionEmpty({ typed, hint, none }: {
  typed: { get: () => boolean; subscribe: (listener: () => void) => () => void };
  hint: string;
  none: string;
}) {
  const hasTyped = useSyncExternalStore(typed.subscribe, typed.get, typed.get);
  return <Text type="supporting" color="secondary">{hasTyped ? none : hint}</Text>;
}

export function Composer({
  client, draft, update, canSend, running, run, submit, stop, projects, isNew, reservedMentions = 0, handleRef,
  variant, agentName, placeholder, hint, queued = false, queue, embedded = false, pageContext, autoFocus = false,
}: {
  client: Client;
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  canSend: boolean;
  running: boolean;
  run?: Run;
  submit: (text?: string) => void;
  stop: () => void;
  projects: Project[];
  isNew: boolean;
  reservedMentions?: number;
  /** Lets the screen put the caret in the box: after a new chat starts, on New chat, and for "Edit message". */
  handleRef?: Ref<ChatComposerInputHandle>;
  /** `hero` is the centred new-chat composer with its suggestions; `dock` sits under the transcript. */
  variant: 'hero' | 'dock';
  agentName: string;
  placeholder: string;
  /** A quiet line under the new-chat composer: which agent answers, and what it is for. */
  hint?: ReactNode;
  /** A draft that sends by itself when the running reply ends. */
  queued?: boolean;
  queue?: () => void;
  embedded?: boolean;
  /** What the assistant panel shares with the agent, drawn as the first chip of the context row. */
  pageContext?: string;
  autoFocus?: boolean;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const fileInput = useRef<HTMLInputElement>(null);
  const input = useRef<ChatComposerInputHandle>(null);
  const [fileError, setFileError] = useState<string>();
  const [suggestion, setSuggestion] = useState(0);
  const files = run?.status === 'preparing' ? run.submission?.files ?? [] : draft.files ?? [];
  const mentions = draft.mentions ?? [];
  const remaining = maxMentions - files.length - mentions.length - reservedMentions;
  const preparing = run?.status === 'preparing';
  const empty = !draft.text.trim();
  const tooLong = draft.text.length > maxMessageLength;

  // The search and the chosen-document callback outlive a render, so they read what is current through refs.
  const latest = useRef({ mentions, update, t });
  useEffect(() => { latest.current = { mentions, update, t }; });

  const setHandle = (handle: ChatComposerInputHandle | null) => {
    input.current = handle;
    if (typeof handleRef === 'function') handleRef(handle);
    else if (handleRef) handleRef.current = handle;
  };

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  /** `@` in the draft opens the list of documents. The list is as long as the server's answer and holds only documents that are ready and not yet mentioned. */
  // Whether the person has typed anything after the "@" yet. It decides what the list says when it is empty:
  // how to start, or that nothing matched.
  const typed = useMemo(() => {
    let value = false;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set(next: boolean) {
        if (value === next) return;
        value = next;
        listeners.forEach((listener) => listener());
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  }, []);

  const source = useMemo<SearchSource>(() => {
    let controller: AbortController | undefined;
    let failedAt = 0;
    return {
      bootstrap: () => [],
      cancel: () => controller?.abort(),
      search: async (query) => {
        // The box also asks with an empty query to learn whether the source is slow, so that call must change nothing.
        const term = query.trim();
        typed.set(term.length > 0);
        if (!term) return [];
        controller?.abort();
        controller = new AbortController();
        try {
          const found = await client.searchDocuments(term, controller.signal);
          return found
            .filter((doc) => (!doc.status || doc.status === 'COMPLETED') && !latest.current.mentions.some(({ document_id }) => document_id === doc.id))
            .map((doc): SearchableItem<DocumentItem> => ({ id: doc.id, label: doc.title, auxiliaryData: doc }));
        } catch (error) {
          if (!(error instanceof DOMException && error.name === 'AbortError') && Date.now() - failedAt > 5_000) {
            failedAt = Date.now();
            toast({ tone: 'danger', title: latest.current.t('documentsUnavailable') });
          }
          return [];
        }
      },
    };
  }, [client, typed]);

  const triggers = useMemo<ChatComposerTrigger[] | undefined>(() => remaining > 0 && !running ? [{
    character: '@',
    searchSource: source,
    menuLabel: t('searchDocuments'),
    emptySearchText: <MentionEmpty typed={typed} hint={t('chat.mention.hint')} none={t('noDocuments')} />,
    loadingText: t('loading'),
    renderItem: (item) => {
      const doc = item.auxiliaryData as DocumentItem | undefined;
      return (
        <HStack gap={2} vAlign="center" width="100%">
          <Icon icon={FileText} size="sm" color="secondary" />
          <StackItem size="fill"><Text maxLines={1}>{item.label}</Text></StackItem>
          {doc?.total_pages ? <Text type="supporting" color="secondary">{intl.formatMessage({ id: 'pageTotal' }, { count: doc.total_pages })}</Text> : null}
        </HStack>
      );
    },
    onSelect: (item) => {
      const doc = item.auxiliaryData as DocumentItem;
      latest.current.update({ mentions: [...latest.current.mentions, mention(doc.id, doc.title)] });
      return `@${doc.title} `;
    },
  }] : undefined, [intl, remaining, running, source, typed]);

  function selectFiles(selected: FileList | File[]) {
    if (running) return;
    const current = draft.files ?? [];
    const key = (file: File) => JSON.stringify([file.name, file.size, file.lastModified]);
    const known = new Set(current.map(({ file }) => key(file)));
    const unique = [...new Map([...selected].filter((file) => !known.has(key(file))).map((file) => [key(file), file])).values()];
    const valid = unique.filter((file) => file.size > 0 && file.size <= maxFileBytes && Array.from(file.name).length <= 255);
    setFileError(valid.length !== unique.length ? 'fileLimit' : valid.length > remaining ? 'attachmentLimit' : undefined);
    update({
      files: [...current, ...valid.slice(0, Math.max(0, remaining)).map((file) => ({
        id: String(nextFileId++), file, state: 'staged' as const,
      }))],
    });
  }

  /** Types an `@` where the caret is, as a person would, so the list of documents opens. */
  function typeAt() {
    const handle = input.current;
    if (!handle) return;
    handle.focus();
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const before = node?.nodeType === Node.TEXT_NODE ? (node.textContent ?? '').slice(0, selection?.anchorOffset ?? 0) : '';
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    handle.insertText(`${lead}@`);
    // The box opens its list on typing; inserting text from code does not count as typing, so it is told.
    document.activeElement?.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '@' }));
  }

  /** Puts `text` in the box, then runs `next` once the box shows it. */
  const afterText = useRef<{ text: string; next: () => void } | undefined>(undefined);
  useEffect(() => {
    const pending = afterText.current;
    if (!pending || draft.text !== pending.text) return;
    afterText.current = undefined;
    pending.next();
  });
  function setThen(text: string, next: () => void) {
    if (draft.text === text) {
      next();
      return;
    }
    afterText.current = { text, next };
    update({ text });
  }

  function startMention(prefix?: string) {
    if (running || remaining <= 0) return;
    if (prefix == null) typeAt();
    else setThen(prefix, typeAt);
  }

  const handlers: SuggestionHandlers = {
    prompt(text) { setThen(text, () => input.current?.focus()); },
    mention(prefix) { startMention(prefix); },
    attach(text) {
      if (empty && text) update({ text });
      fileInput.current?.click();
    },
  };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // An open list of documents has already taken its own keys (arrows, Enter, Tab, Escape) before this runs.
    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (composing) return;
    if (event.key === 'Escape' && running) {
      event.preventDefault();
      stop();
      return;
    }
    if (variant === 'hero' && empty && !running && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setSuggestion((index) => (index + (event.key === 'ArrowDown' ? 1 : -1) + suggestionCount) % suggestionCount);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      if (variant === 'hero' && empty && !running) {
        event.preventDefault();
        runSuggestion(suggestion, handlers, (id) => t(id));
      } else if (running) {
        // The draft is kept and goes out when the reply ends.
        event.preventDefault();
        if (!empty) queue?.();
      } else if (!canSend) {
        // Not allowed to send yet (the conversation is loading, or the text is too long): keep the text.
        event.preventDefault();
      }
    }
  }

  const stopBusy = run?.status === 'saving' || Boolean(run?.stopRequested);
  const hasContext = files.length > 0 || mentions.length > 0 || Boolean(pageContext);
  const contextLabel = pageContext ? t('chat.composer.context') : t('chat.context', { count: files.length + mentions.length });
  const note = running && !empty ? t(queued ? 'chat.draftQueued' : 'chat.draftKept') : undefined;
  const status = fileError ? { type: 'error' as const, message: t(fileError) }
    : tooLong ? { type: 'error' as const, message: t('chat.tooLong', { max: intl.formatNumber(maxMessageLength) }) } : undefined;

  return (
    <VStack gap={6} width="100%">
      <ChatComposer
        value={draft.text}
        onChange={(text) => { setFileError(undefined); update({ text }); }}
        onSubmit={(text) => submit(text)}
        onStop={stop}
        isStopShown={running}
        placeholder={running ? t('chat.placeholder.queue') : placeholder}
        density={embedded ? 'compact' : 'balanced'}
        status={status}
        drawer={hasContext ? (
          <ChatComposerDrawer>
            <HStack gap={2} wrap="wrap" role="list" aria-label={contextLabel}>
              {pageContext && <Token role="listitem" label={pageContext} icon={<Icon icon={FileText} size="xsm" />} />}
              {mentions.map((item) => (
                <Token key={item.document_id} role="listitem" label={`@${item.document_name}`} color="blue" isDisabled={running}
                  onRemove={() => update({ mentions: mentions.filter(({ document_id }) => document_id !== item.document_id) })} />
              ))}
              {files.map((item) => (
                <FileToken key={item.id} item={item} t={t} disabled={preparing || running}
                  remove={() => update({ files: files.filter(({ id }) => id !== item.id) })} />
              ))}
            </HStack>
          </ChatComposerDrawer>
        ) : undefined}
        headerContext={note ? <Text type="supporting" color="secondary" role="status">{note}</Text> : undefined}
        input={(
          <ChatComposerInput
            handleRef={setHandle}
            label={t('chat.messageTo', { agent: agentName })}
            triggers={triggers}
            debounceMs={200}
            pasteAsToken={false}
            onFiles={selectFiles}
            onKeyDown={onKeyDown}
            maxRows={embedded ? 6 : 8}
          />
        )}
        footerActions={(
          <>
            <input ref={fileInput} type="file" multiple hidden aria-label={t('attachFiles')} onChange={(event) => {
              if (event.target.files) selectFiles(event.target.files);
              event.target.value = '';
            }} />
            <IconButton variant="ghost" size="sm" label={t('chat.addContext')} icon={<Icon icon={Plus} size="sm" />}
              isDisabled={running || remaining <= 0} onClick={() => fileInput.current?.click()} />
            {!running && (
              <Button variant="ghost" size="sm" label={t('mention')} aria-label={t('chat.mentionDocument')} icon={<Icon icon={AtSign} size="sm" />}
                isDisabled={remaining <= 0} onClick={() => startMention()} />
            )}
            <AgentPicker client={client} agentId={draft.agentId} onChange={(agentId) => update({ agentId })} />
            {isNew && !embedded && (
              <ProjectPicker projects={projects} projectId={draft.projectId} onChange={(projectId) => update({ projectId })} isDisabled={running} />
            )}
          </>
        )}
        sendButton={running && stopBusy
          ? <IconButton variant="secondary" label={t('stop')} icon={<Icon icon={Square} size="sm" />} isDisabled />
          : <ChatSendButton isDisabled={!canSend} onSend={() => submit()} />} />
      {variant === 'hero' && hint}
      {variant === 'hero' && <Suggestions handlers={handlers} active={empty && !running ? suggestion : -1} />}
    </VStack>
  );
}

/**
 * One attachment in the context row. Each state has its own mark besides its colour: a paperclip while it waits to be sent,
 * a spinner while it uploads, a dot-less "reading" while it is processed, a check when it is ready and an alert when it failed.
 */
function FileToken({ item, t, remove, disabled }: {
  item: Attachment; t: (id: string, values?: Record<string, string | number>) => string; remove: () => void; disabled: boolean;
}) {
  const state = item.state;
  const removable = state !== 'uploading' && state !== 'processing';
  const mark: LucideIcon | undefined = state === 'uploading' || state === 'processing' ? LoaderCircle
    : state === 'ready' ? Check : state === 'failed' ? CircleAlert : Paperclip;
  return (
    <Token role="listitem" label={item.file.name} icon={<Icon icon={mark} size="xsm" />}
      color={state === 'ready' ? 'green' : state === 'failed' ? 'red' : state === 'staged' ? 'default' : 'blue'}
      description={state === 'staged' ? undefined : t(`chat.chip.${state}`)}
      endContent={state === 'staged' || state === 'ready' ? undefined : <Text type="supporting" color="inherit">{t(`chat.chip.${state}`)}</Text>}
      isDisabled={disabled && removable}
      onRemove={removable ? remove : undefined} />
  );
}
