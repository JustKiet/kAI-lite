import { VStack } from '@astryxdesign/core/Stack';
import type { CSSProperties } from 'react';
import wordmark from './wordmark.svg';

const colors = { text: 'var(--color-text-primary)', white: 'var(--color-on-dark)' };

/** "kAI" in the brand's letters: in the colour of the text around it, or white for use on the silk. */
export function Wordmark({ color = 'text', width, style }: {
  color?: keyof typeof colors; width: CSSProperties['width']; style?: CSSProperties;
}) {
  return (
    <VStack
      role="img"
      aria-label="kAI"
      style={{ aspectRatio: '187 / 100', width, backgroundColor: colors[color], mask: `url("${wordmark}") center / contain no-repeat`, ...style }}
    />
  );
}
