import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { FileText } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { Markdown } from '../chat/Markdown';
import { Appear } from '../shell/Appear';
import { assistantKeys } from './dock';
import { useFormat } from './format';
import { CopyButton } from './parts';
import type { DocumentRecord } from './records';
import { useText } from './text';

/** The summary the service wrote, under a line that says so and offers the assistant. */
export function Summary({ item, askAbout, asking, opener, after }: {
  item: DocumentRecord;
  askAbout: () => void;
  /** The assistant is open, so the button to open it is away. */
  asking: boolean;
  /** The "Ask about it" button is where focus returns to when the assistant closes. */
  opener?: Ref<HTMLButtonElement>;
  after?: ReactNode;
}) {
  const t = useText();
  const format = useFormat();
  const written = format.dateTime(item.ingestion?.completed_at);
  if (!item.summary) {
    return (
      <VStack gap={6}>
        <EmptyState headingLevel={2} icon={<Icon icon={FileText} size="lg" />} title={t('doc.summary.none')} description={t('doc.summary.noneText')} />
        {after}
      </VStack>
    );
  }
  const text = item.summary;
  return (
    <VStack gap={6} maxWidth={760}>
      <HStack gap={2} vAlign="center" wrap="wrap">
        <Text type="supporting">{written ? t('doc.summary.byAt', { when: written }) : t('doc.summary.by')}</Text>
        <HStack gap={2} vAlign="center">
          <CopyButton text={() => text} label={t('doc.copySummary')}>{t('doc.copy')}</CopyButton>
          <Appear shown={!asking}>
            <Button ref={opener} label={t('doc.askAbout')} variant="secondary" size="sm" endContent={<Kbd keys={assistantKeys} />} onClick={askAbout} />
          </Appear>
        </HStack>
      </HStack>
      <Markdown text={text} headingLevelStart={2} />
      {after}
    </VStack>
  );
}
