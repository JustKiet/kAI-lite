import { defineTheme, Theme } from '@astryxdesign/core/theme';
import type { ReactNode } from 'react';
import { usePreferences, useThemeMode, type TextSize } from '../shell/preferences';
import { kaiTheme } from './kaiTheme';

/**
 * Settings › Appearance › Chat text size, on Astryx: the kAI theme with only its body text re-pointed, applied by a
 * nested <Theme> around chat message text. Compact reads as Astryx's `supporting` size, Large as its `large` size, the
 * same mapping the Appearance preview shows. "Default" adds nothing.
 */
const readingThemes: Record<Exclude<TextSize, 'default'>, ReturnType<typeof defineTheme>> = {
  compact: defineTheme({
    name: 'kai-reading-compact',
    extends: kaiTheme,
    tokens: { '--text-body-size': 'var(--font-size-sm)', '--text-code-size': 'var(--font-size-sm)', '--text-body-leading': '1.6667', '--text-code-leading': '1.6667' },
  }),
  large: defineTheme({
    name: 'kai-reading-large',
    extends: kaiTheme,
    tokens: { '--text-body-size': 'var(--font-size-lg)', '--text-code-size': 'var(--font-size-lg)', '--text-body-leading': '1.4', '--text-code-leading': '1.4' },
  }),
};

/** Chat message text at the size chosen in Settings › Appearance. */
export function ReadingSize({ children }: { children: ReactNode }) {
  const size = usePreferences((state) => state.textSize);
  const mode = useThemeMode();
  if (size === 'default') return <>{children}</>;
  return <Theme theme={readingThemes[size]} mode={mode}>{children}</Theme>;
}
