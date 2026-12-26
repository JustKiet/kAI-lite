import { Button } from '@astryxdesign/core/Button';
import { Code } from '@astryxdesign/core/Code';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Section } from '@astryxdesign/core/Section';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { CircleAlert, FileText, Pencil } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Client } from '../platform/client';
import type { DocumentChunk } from '../platform/workspace';
import { isMod } from '../shell/preferences';
import { chunkPath, libraryKey, type DocumentRecord } from './records';
import { useText } from './text';

export const chunksKey = (id: string) => [...libraryKey, id, 'chunks'];

/** The passages search and the agents retrieve. One can be edited at a time; saving re-indexes it. */
export function Chunks({ client, item, query }: {
  client: Client;
  item: DocumentRecord;
  query: UseQueryResult<{ chunks: DocumentChunk[] }>;
}) {
  const t = useText();
  const cache = useQueryClient();
  const [editing, setEditing] = useState<{ id: string; original: string; text: string }>();
  /** Each chunk's Edit button, so focus can return to the one whose editor just closed. */
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());
  const back = useRef<string>(undefined);
  const save = useMutation({
    mutationFn: (part: { id: string; text: string }) => client.updateChunk(item.id, part.id, part.text),
    onSuccess: () => {
      back.current = editing?.id;
      setEditing(undefined);
      void cache.invalidateQueries({ queryKey: chunksKey(item.id) });
    },
  });

  // After an editor closes, focus returns to its Edit button.
  useEffect(() => {
    if (editing || !back.current) return;
    const id = back.current;
    back.current = undefined;
    requestAnimationFrame(() => buttons.current.get(id)?.focus());
  }, [editing]);

  function open(part: DocumentChunk) {
    save.reset();
    setEditing({ id: part.id, original: part.text, text: part.text });
  }

  function close() {
    if (save.isPending) return;
    if (editing) back.current = editing.id;
    setEditing(undefined);
  }

  function submit() {
    if (!editing || save.isPending || !editing.text.trim() || editing.text === editing.original) return;
    save.mutate({ id: editing.id, text: editing.text });
  }

  const chunks = query.data?.chunks ?? [];
  return (
    <VStack gap={4} maxWidth={824}>
      <Text type="supporting">{t('doc.chunks.intro')}</Text>
      {query.isPending && (
        <VStack role="status" aria-busy="true" aria-label={t('loading')}>
          {[0, 1, 2].map((index) => (
            <Section key={index} variant="transparent" dividers={['bottom']} paddingInline={6}>
              <VStack gap={2}>
                <Skeleton index={index} width={144} height={12} />
                <Skeleton index={index} width="92%" height={16} />
                <Skeleton index={index} width="64%" height={16} />
              </VStack>
            </Section>
          ))}
        </VStack>
      )}
      {query.isError && (
        <VStack role="alert">
          <EmptyState headingLevel={2} icon={<Icon icon={CircleAlert} size="lg" />} title={t('doc.detailFailed')}
            actions={<Button label={t('retry')} size="sm" variant="secondary" onClick={() => void query.refetch()} />} />
        </VStack>
      )}
      {query.isSuccess && chunks.length === 0 && <EmptyState headingLevel={2} icon={<Icon icon={FileText} size="lg" />} title={t('noDocumentChunks')} />}
      <VStack>
        {chunks.map((part) => {
          const number = part.chunk_index + 1;
          const path = chunkPath(part);
          const mine = editing?.id === part.id ? editing : undefined;
          return (
            <Section key={part.id} variant={mine ? 'muted' : 'transparent'} dividers={['bottom']} paddingInline={6} role="article"
              aria-label={t('doc.chunk.label', { n: number })}>
              <VStack gap={3}>
                <HStack gap={2} vAlign="center">
                  <Code>#{number}</Code>
                  {path && <Text type="supporting" maxLines={1}>{path}</Text>}
                  <StackItem size="fill" />
                  {mine ? (
                    <HStack gap={2} vAlign="center">
                      <Icon icon={Pencil} size="sm" color="accent" />
                      <Text type="supporting" color="accent">{t('doc.chunk.editing')}</Text>
                    </HStack>
                  ) : item.can_manage && (
                    <Button
                      ref={(node) => { buttons.current.set(part.id, node); }}
                      label={t('doc.chunk.edit')}
                      aria-label={t('doc.chunk.editAria', { n: number })}
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={Pencil} />}
                      isDisabled={save.isPending}
                      onClick={() => open(part)}
                    />
                  )}
                </HStack>
                {mine ? (
                  <>
                    <Editor
                      label={t('doc.chunk.editAria', { n: number })}
                      value={mine.text}
                      isDisabled={save.isPending}
                      onChange={(text) => setEditing({ ...mine, text })}
                      onCancel={close}
                      onSubmit={submit}
                    />
                    {save.isError && (
                      <HStack gap={2} vAlign="center" role="alert">
                        <Icon icon={CircleAlert} size="sm" color="error" />
                        <Text type="supporting">{t('updateFailed')}</Text>
                      </HStack>
                    )}
                    <HStack gap={2} hAlign="end">
                      <Button label={t('cancel')} variant="secondary" size="sm" isDisabled={save.isPending} onClick={close} />
                      <Button label={t('doc.chunk.save')} variant="primary" size="sm" isLoading={save.isPending}
                        isDisabled={save.isPending || !mine.text.trim() || mine.text === mine.original} onClick={submit} />
                    </HStack>
                  </>
                ) : (
                  // A chunk keeps the line breaks of the text it was cut from; Astryx's Text has no setting for that.
                  <Text as="p" style={{ whiteSpace: 'pre-wrap' }}>{part.text}</Text>
                )}
              </VStack>
            </Section>
          );
        })}
      </VStack>
    </VStack>
  );
}

/**
 * The text of a chunk, in a box that grows with it. Esc cancels and Ctrl/Cmd+Enter saves; Astryx's TextArea has no key
 * handler, so these listen on the element itself (which also keeps Esc from reaching anything behind it).
 */
function Editor({ label, value, isDisabled, onChange, onCancel, onSubmit }: {
  label: string;
  value: string;
  isDisabled: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ onCancel, onSubmit });
  latest.current = { onCancel, onSubmit };
  useEffect(() => {
    const area = ref.current;
    if (!area) return undefined;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    function listen(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        latest.current.onCancel();
      } else if (event.key === 'Enter' && isMod(event)) {
        event.preventDefault();
        latest.current.onSubmit();
      }
    }
    area.addEventListener('keydown', listen);
    return () => area.removeEventListener('keydown', listen);
  }, []);
  // About one row for every 90 characters and every line break: from 4 rows to 14, then the box scrolls.
  const rows = Math.min(14, Math.max(4, Math.ceil(value.length / 90) + value.split('\n').length - 1));
  return <TextArea ref={ref} label={label} isLabelHidden value={value} rows={rows} isDisabled={isDisabled} onChange={onChange} />;
}
