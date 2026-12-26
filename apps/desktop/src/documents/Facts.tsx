import { Code } from '@astryxdesign/core/Code';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useIntl } from 'react-intl';
import { formatSize, timestamp, typeName, useFormat } from './format';
import { CopyButton } from './parts';
import { mentionText, type DocumentRecord } from './records';
import { useText } from './text';

/** Type, size, when it was uploaded and became ready, then the text that mentions it in a chat. */
export function Facts({ item, title, mine, chunkCount, page, mentionable = true }: {
  item: DocumentRecord;
  title: string;
  /** A document still being read can't be mentioned yet, so the box is left out. */
  mentionable?: boolean;
  /** The signed-in person uploaded it, so "by you" is true. The service gives no one else's name. */
  mine: boolean;
  chunkCount?: number;
  /** A page to mention instead of the whole document. */
  page?: number;
}) {
  const t = useText();
  const intl = useIntl();
  const format = useFormat();
  const ready = item.ingestion?.status === 'COMPLETED' ? item.ingestion.completed_at : undefined;
  const took = ready && item.created_at ? (timestamp(ready) ?? 0) - (timestamp(item.created_at) ?? 0) : undefined;
  const mention = mentionText(title, page);
  const uploaded = format.dateTime(item.created_at);
  const readyTime = ready ? format.time(ready) : undefined;
  return (
    <VStack gap={6}>
      <MetadataList label={{ position: 'top' }} aria-label={t('doc.facts')}>
        <MetadataListItem label={t('doc.fact.type')}>{typeName(item.original_filename, item.content_type)}</MetadataListItem>
        {item.total_pages ? <MetadataListItem label={t('doc.fact.pages')}>{intl.formatNumber(item.total_pages)}</MetadataListItem> : null}
        {chunkCount != null ? <MetadataListItem label={t('doc.fact.chunks')}>{intl.formatNumber(chunkCount)}</MetadataListItem> : null}
        <MetadataListItem label={t('doc.fact.size')}>{formatSize(intl, item.size_bytes)}</MetadataListItem>
        {uploaded ? (
          <MetadataListItem label={t('doc.fact.uploaded')}>
            {uploaded}{mine ? <Text type="supporting"> · {t('doc.byYou')}</Text> : null}
          </MetadataListItem>
        ) : null}
        {readyTime ? (
          <MetadataListItem label={t('doc.fact.ready')}>
            {took != null && took > 0 ? t('doc.readyAt', { time: readyTime, duration: format.duration(took) }) : readyTime}
          </MetadataListItem>
        ) : null}
        <MetadataListItem label={t('doc.fact.file')}>
          <Text maxLines={2} wordBreak="break-all">{item.original_filename}</Text>
        </MetadataListItem>
      </MetadataList>

      {mentionable && (
        <VStack gap={2} hAlign="start">
          <Text as="h2" type="label">{t('doc.mention.title')}</Text>
          <Code>{mention}</Code>
          <CopyButton text={() => mention} label={t('doc.copyMention')}>{t('doc.copy')}</CopyButton>
          <Text type="supporting">{t('doc.mention.hint')}</Text>
        </VStack>
      )}
    </VStack>
  );
}
