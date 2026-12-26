import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { CalendarDays, FileText, Table2, type LucideIcon } from 'lucide-react';
import { useId } from 'react';
import { useIntl } from 'react-intl';

export interface SuggestionHandlers {
  /** Replace the draft with a prompt and put the caret at its end. */
  prompt: (text: string) => void;
  /** Start an `@` mention after the given text. */
  mention: (prefix: string) => void;
  /** Open the file picker, filling the draft with the prompt when it is empty. */
  attach: (prompt: string) => void;
}

interface Suggestion { key: string; icon: LucideIcon; run: (handlers: SuggestionHandlers, text: (id: string) => string) => void }

/**
 * Only starts the chat can really do: a prompt, a mention or an attachment. The board's "Use a skill"
 * is left out, because a chat message carries no skill, only the agent's own.
 */
const suggestions: Suggestion[] = [
  { key: 'summarize', icon: FileText, run: (handlers, text) => handlers.mention(text('chat.suggest.summarizePrompt')) },
  { key: 'plan', icon: CalendarDays, run: (handlers, text) => handlers.prompt(text('chat.suggest.planPrompt')) },
  { key: 'sheet', icon: Table2, run: (handlers, text) => handlers.attach(text('chat.suggest.sheetPrompt')) },
];

export const suggestionCount = suggestions.length;

/** Runs the suggestion at `index`: what Enter does in an empty new-chat composer. */
export function runSuggestion(index: number, handlers: SuggestionHandlers, text: (id: string) => string) {
  suggestions[index]?.run(handlers, text);
}

/** The cards under the new-chat composer. The card at `active` is marked and shows its Enter keycap. */
export function Suggestions({ handlers, active }: { handlers: SuggestionHandlers; active: number }) {
  const intl = useIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const labelId = useId();
  return (
    <VStack gap={2} role="group" aria-labelledby={labelId}>
      <HStack gap={2} vAlign="center">
        <StackItem size="fill"><Text type="supporting" color="secondary" id={labelId}>{t('chat.suggestions')}</Text></StackItem>
        {/* Only text changes here when the marked card appears and goes, so nothing under it moves. */}
        {active >= 0 && <Text type="supporting" color="secondary" aria-hidden>{t('chat.suggest.keys')}</Text>}
      </HStack>
      <Grid columns={{ minWidth: 200 }} gap={3}>
        {suggestions.map(({ key, icon, run }, index) => (
          <ClickableCard key={key} label={t(`chat.suggest.${key}`)} variant={active === index ? 'blue' : 'muted'} padding={3} onClick={() => run(handlers, t)}>
            <HStack gap={3} vAlign="center" width="100%">
              <Icon icon={icon} size="md" color={active === index ? 'accent' : 'secondary'} />
              <StackItem size="fill">
                <VStack gap={1}>
                  <Text type="label" weight="semibold">{t(`chat.suggest.${key}`)}</Text>
                  <Text type="supporting" color="secondary">{t(`chat.suggest.${key}Hint`)}</Text>
                </VStack>
              </StackItem>
            </HStack>
          </ClickableCard>
        ))}
      </Grid>
    </VStack>
  );
}
