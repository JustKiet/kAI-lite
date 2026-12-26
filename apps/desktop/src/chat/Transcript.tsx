import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { ChatMessage, ChatMessageBubble, ChatMessageMetadata, ChatTokenizedText, type ChatComposerToken } from '@astryxdesign/core/Chat';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { useClipboard } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Link } from '@astryxdesign/core/Link';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, Check, Copy, Paperclip, Pencil, RotateCcw } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { Artifact, Citation, Client, ContentBlock, DocumentItem, DocumentMention, TraceStep } from '../platform/client';
import { isMod } from '../shell/preferences';
import { toast } from '../shell/toast';
import { formatSize, kindLabel } from './format';
import { ReadingSize } from '../theme/ReadingSize';
import { Markdown } from './Markdown';
import { FileCards, SourceCards, ToolSteps } from './Reply';
import type { Panel } from './Sources';
import type { Attachment } from './uploads';

/* ---------- the person's message ---------- */

/** What a message says, with its line breaks kept and each `@Title` of a document it mentions as a link that opens that document. */
function MessageText({ text, documents, open }: { text: string; documents: DocumentItem[]; open: (item: DocumentItem) => void }) {
  const tokens = useMemo(() => documents
    .filter((item) => item.title)
    .sort((a, b) => b.title.length - a.title.length)
    .map((item): ChatComposerToken => ({
      value: `@${item.title}`,
      render: () => <Link type="inherit" onClick={() => open(item)}>{`@${item.title}`}</Link>,
    })), [documents, open]);
  return (
    <>
      {text.split('\n').map((line, index) => (
        <Fragment key={index}>
          {index > 0 && <br />}
          <ChatTokenizedText tokens={tokens}>{line}</ChatTokenizedText>
        </Fragment>
      ))}
    </>
  );
}

export function UserMessage({ message, client, open, edit, pending, notice }: {
  message: { content: string; mentioned_document_ids?: string[] | null };
  client: Client;
  open: (panel: Panel) => void;
  /** Offers the edit pencil. */
  edit?: () => void;
  /** Files being prepared for a message that has not been saved yet. */
  pending?: { files: Attachment[]; mentions: DocumentMention[] };
  /** Something to show right under the bubble, such as a "Not sent" banner. */
  notice?: ReactNode;
}) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const ids = message.mentioned_document_ids ?? [];
  const known = useQuery({
    queryKey: ['chat-mentioned-documents', ids],
    enabled: ids.length > 0,
    queryFn: ({ signal }) => client.documentsById(ids, signal),
  });
  const documents = useMemo(() => known.data ?? [], [known.data]);
  const openDocument = useMemo(() => (item: DocumentItem) => open({ type: 'document', id: item.id, title: item.title }), [open]);
  return (
    <ChatMessage sender="user">
      <AttachedFiles documents={documents} pending={pending} open={openDocument} />
      <ChatMessageBubble metadata={edit ? (
        <ChatMessageMetadata footer={<IconButton variant="ghost" size="sm" label={t('editMessage')} icon={<Icon icon={Pencil} size="sm" />} onClick={edit} />} />
      ) : undefined}>
        <ReadingSize><MessageText text={message.content} documents={documents} open={openDocument} /></ReadingSize>
      </ChatMessageBubble>
      {notice}
    </ChatMessage>
  );
}

const fileLimit = 4;

function AttachedFiles({ documents, pending, open }: {
  documents: DocumentItem[];
  pending?: { files: Attachment[]; mentions: DocumentMention[] };
  open: (item: DocumentItem) => void;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const [all, setAll] = useState(false);
  const live = [
    ...(pending?.files ?? []).map((item) => ({
      key: `file-${item.id}`, name: item.file.name, mime: item.file.type, size: item.file.size, state: item.state, unreadable: item.unreadable,
    })),
    ...(pending?.mentions ?? []).filter((item) => !documents.some((doc) => doc.id === item.document_id))
      .map((item) => ({ key: `mention-${item.document_id}`, name: item.document_name, mime: '', size: 0, state: 'mentioned' as const, unreadable: undefined })),
  ];
  const total = documents.length + live.length;
  if (!total) return null;
  const limit = all ? total : fileLimit;
  const shownDocuments = documents.slice(0, limit);
  const shownLive = live.slice(0, Math.max(0, limit - shownDocuments.length));
  return (
    <VStack gap={2} align="end" maxWidth="100%">
      <HStack gap={2} wrap="wrap" hAlign="end">
        {shownDocuments.map((doc) => {
          const pages = doc.total_pages ? t('pageTotal', { count: doc.total_pages }) : '';
          const attached = doc.scope_type === 'CONVERSATION';
          const details = [t(attached ? 'chat.attached' : 'chat.mentioned'), pages, doc.size_bytes ? formatSize(intl, doc.size_bytes) : ''].filter(Boolean).join(' · ');
          return (
            <ClickableCard key={doc.id} label={doc.title} variant="muted" padding={3} maxWidth={280} onClick={() => open(doc)}>
              <VStack gap={1} align="start">
                <HStack gap={2} vAlign="center">
                  <Badge variant="neutral" label={kindLabel(doc.original_filename || doc.title, doc.content_type)} />
                  {attached ? <Icon icon={Paperclip} size="xsm" color="secondary" /> : null}
                  <Text type="supporting" color="secondary" maxLines={1}>{details}</Text>
                </HStack>
                <Text type="label" weight="semibold" maxLines={1}>{doc.title}</Text>
                {doc.summary ? <Text type="supporting" color="secondary" maxLines={2}>{doc.summary}</Text> : null}
              </VStack>
            </ClickableCard>
          );
        })}
        {shownLive.map((item) => {
          const failed = item.state === 'failed';
          const working = item.state === 'staged' || item.state === 'uploading' || item.state === 'processing';
          const label = failed ? t(item.unreadable ? 'chat.file.failed' : 'chat.file.notUploaded')
            : item.state === 'ready' ? [t('chat.attached'), item.size ? formatSize(intl, item.size) : ''].filter(Boolean).join(' · ')
              : item.state === 'mentioned' ? t('chat.mentioned')
                : item.state === 'processing' ? t('chat.file.reading') : t('chat.file.uploading');
          return (
            <Card key={item.key} variant={failed ? 'red' : 'muted'} padding={3} maxWidth={280}
              aria-busy={item.state === 'uploading' || item.state === 'processing' || undefined}>
              <VStack gap={1} align="start">
                <HStack gap={2} vAlign="center">
                  <Badge variant="neutral" label={kindLabel(item.name, item.mime)} />
                  {item.state !== 'mentioned' ? <Icon icon={Paperclip} size="xsm" color="secondary" /> : null}
                  <Text type="supporting" color="secondary" maxLines={1}>{label}</Text>
                </HStack>
                <Text type="label" weight="semibold" maxLines={1}>{item.name}</Text>
                {working ? <Text type="supporting" color="secondary">{t('chat.file.wait')}</Text>
                  : failed ? <Text type="supporting" color="secondary">{t(item.unreadable ? 'chat.file.failedHint' : 'chat.file.retryHint')}</Text> : null}
              </VStack>
            </Card>
          );
        })}
      </HStack>
      {total > fileLimit && (
        <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}
          label={all ? t('chat.showFewer') : t('chat.moreFiles', { count: total - fileLimit })} />
      )}
    </VStack>
  );
}

/** Edit-in-place: the text, what it will delete, and the two ways out. */
export function EditBox({ initial, later, onCancel, onSave }: {
  initial: string;
  /** How many messages after this one the resend will delete. */
  later: number;
  onCancel: () => void;
  onSave: (text: string) => void;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLTextAreaElement>(null);
  const valid = Boolean(value.trim());
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  const save = () => { if (valid) onSave(value.trim()); };
  return (
    <ChatMessage sender="user">
      <ChatMessageBubble variant="ghost" width="100%">
        <VStack gap={3} role="group" aria-label={t('editMessage')}>
          <TextArea ref={input} label={t('editMessage')} isLabelHidden value={value} onChange={setValue} rows={4} htmlMaxLength={10_000} width="100%"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onCancel();
              } else if (event.key === 'Enter' && isMod(event.nativeEvent) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                save();
              }
            }} />
          {later > 0 && <Banner status="warning" title={t('chat.edit.deletes', { count: later })} collapsible={false} />}
          <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
            <HStack gap={3} vAlign="center" wrap="wrap">
              <HStack gap={1} vAlign="center"><Text type="supporting" color="secondary">{t('cancel')}</Text><Kbd keys="Esc" /></HStack>
              <HStack gap={1} vAlign="center"><Text type="supporting" color="secondary">{t('chat.edit.save')}</Text><Kbd keys="mod+Enter" /></HStack>
            </HStack>
            <HStack gap={2}>
              <Button variant="secondary" size="sm" label={t('cancel')} onClick={onCancel} />
              <Button variant="primary" size="sm" label={t('chat.edit.save')} isDisabled={!valid} onClick={save} />
            </HStack>
          </HStack>
        </VStack>
      </ChatMessageBubble>
    </ChatMessage>
  );
}

/* ---------- the agent's reply ---------- */

export interface ReplyData {
  content: string;
  blocks: ContentBlock[];
  artifacts: Artifact[];
  citations: Citation[];
  /** Tool steps that arrive before the text is split into blocks. */
  trace?: TraceStep[];
}

/** Copies the reply's Markdown; the label says "Copied" for a moment. */
function CopyAction({ text }: { text: string }) {
  const intl = useIntl();
  const { copy, isCopied } = useClipboard({ announce: intl.formatMessage({ id: 'copied' }) });
  return (
    <Button variant="ghost" size="sm" icon={<Icon icon={isCopied ? Check : Copy} size="sm" />}
      label={intl.formatMessage({ id: isCopied ? 'copied' : 'chat.copy' })}
      onClick={() => {
        void copy(text).then((done) => {
          if (!done) toast({ tone: 'danger', title: intl.formatMessage({ id: 'copyFailed' }) });
        });
      }} />
  );
}

export interface ReplyActions {
  /** Replays the prompt for this reply. */
  retry?: () => void;
  /** Opens the editor on the message that prompted this reply. */
  edit?: () => void;
}

export function ReplyTurn({ agent, data, open, current, streaming = false, status, after, actions }: {
  agent: string;
  data: ReplyData;
  open: (panel: Panel) => void;
  /** The blob id of the file open in the side panel. */
  current?: string;
  /** Text is arriving: new text fades in and tool steps stay open. */
  streaming?: boolean;
  /** The live status line. */
  status?: ReactNode;
  /** Banners and the stopped row, after the content. */
  after?: ReactNode;
  actions?: ReplyActions;
}) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const body = useRef<HTMLElement>(null);
  const { content, blocks, artifacts, citations, trace } = data;
  const imageBlocks = new Set(blocks.flatMap((block) => block.kind === 'image' ? [block.blobId] : []));
  const loose = artifacts.filter((file) => !imageBlocks.has(file.blob_id));
  const openSources = (index?: number) => open({ type: 'sources', citations, focus: index });
  const openFile = (file: Artifact) => open({ type: 'artifact', file });
  const lastText = [...blocks].reverse().find((block) => block.kind === 'text')?.id;
  const sections: ReactNode[] = blocks.length
    ? blocks.flatMap((block): ReactNode[] => {
      if (block.kind === 'text') {
        return [<ReadingSize key={block.id}><Markdown text={block.content} headingLevelStart={2} sourceCount={citations.length} cite={openSources}
          streaming={streaming && block.id === lastText} /></ReadingSize>];
      }
      if (block.kind === 'trace') return [<ToolSteps key={block.id} steps={block.steps} live={streaming} />];
      const file = artifacts.find((item) => item.blob_id === block.blobId);
      return file ? [<FileCards key={block.id} files={[file]} current={current} open={openFile} />] : [];
    })
    : [
      ...(trace?.length ? [<ToolSteps key="trace" steps={trace} live={streaming} />] : []),
      ...(content ? [<ReadingSize key="text"><Markdown text={content} headingLevelStart={2} sourceCount={citations.length} cite={openSources} streaming={streaming} /></ReadingSize>] : []),
    ];
  const hasBody = sections.length > 0 || citations.length > 0 || loose.length > 0;
  const more = [
    ...(content ? [{ id: 'plain', label: t('chat.copyPlain'), icon: <Icon icon={Copy} size="sm" />, onClick: copyPlain }] : []),
    ...(actions?.edit ? [{ id: 'edit', label: t('chat.editPrompt'), icon: <Icon icon={Pencil} size="sm" />, onClick: () => actions.edit?.() }] : []),
    ...(citations.length ? [{ id: 'sources', label: t('chat.viewSources'), icon: <Icon icon={BookOpen} size="sm" />, onClick: () => openSources() }] : []),
  ];

  function copyPlain() {
    const text = body.current?.innerText.trim() || content;
    navigator.clipboard.writeText(text).then(
      () => toast({ tone: 'success', title: t('copied') }),
      () => toast({ tone: 'danger', title: t('copyFailed') }),
    );
  }

  const showActions = actions != null && hasBody && !streaming;
  return (
    // The name: Astryx's own name row is 12px secondary text sitting at the avatar's top edge. It stays, hidden, because it
    // names the message for screen readers ("kAI"); its row is then empty except for its 4px bottom margin. The visible
    // name is the first row of the content, 24px tall, so its middle (4 + 12) meets the 32px avatar's middle (16).
    <ChatMessage sender="assistant" name={<VisuallyHidden>{agent}</VisuallyHidden>} avatar={<Avatar name={agent} size={32} tooltip={false} />}
      aria-busy={streaming || undefined}
      metadata={showActions ? (
        <Toolbar label={t('chat.replyActions')} size="sm" startContent={(
          <>
            {content && <CopyAction text={content} />}
            {actions.retry && <Button variant="ghost" size="sm" icon={<Icon icon={RotateCcw} size="sm" />} label={t('chat.retry')} onClick={actions.retry} />}
            {more.length > 0 && <MoreMenu label={t('chat.moreReplyActions')} size="sm" items={more} />}
          </>
        )} />
      ) : undefined}>
      <HStack height={24} vAlign="center" aria-hidden="true">
        <Text type="label" weight="semibold" maxLines={1}>{agent}</Text>
      </HStack>
      {/* No bubble: a ghost bubble keeps its inline padding, which set the reply in from the sender name. */}
      {hasBody && (
        <VStack ref={body} gap={3} width="100%">
          {sections}
          <FileCards files={loose} current={current} open={openFile} label />
          <SourceCards citations={citations} open={openSources} />
        </VStack>
      )}
      {status}
      {after}
    </ChatMessage>
  );
}
