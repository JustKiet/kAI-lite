import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { LinkProvider } from '@astryxdesign/core/Link';
import viVN from '@astryxdesign/core/locales/vi-VN.generated.js';
import { Theme } from '@astryxdesign/core/theme';
import type { ReactNode } from 'react';
import { useThemeMode } from '../shell/preferences';
import { kaiTheme } from './kai';
import { RouterLink } from './RouterLink';

/**
 * Toasts keep Astryx's default place, the bottom end of the window, raised by 80 px. They are drawn in the browser's top layer,
 * above everything, so at the edge they would cover the save bar docked at the foot of Settings and Admin › Settings and
 * swallow clicks on its Save button while they show.
 */
const toast = { inset: { bottom: 80 } };

/** Astryx's own strings (aria labels, "No results", date pickers) in Vietnamese; English is built in. */
const messages = { 'vi-VN': viVN };

/**
 * Everything Astryx components need above them: the kAI theme in the mode the person chose on this device
 * (System, Light or Dark, live), Astryx's own strings in the app's language, router-aware links, and the layer
 * outlet that toasts, popovers and dialogs use. The app's product copy stays with react-intl; the two providers share
 * `locale` (see App.tsx).
 */
export function AstryxProviders({ locale, children }: { locale: 'en' | 'vi'; children: ReactNode }) {
  const mode = useThemeMode();
  return (
    <Theme theme={kaiTheme} mode={mode}>
      <InternationalizationProvider locale={locale === 'vi' ? 'vi-VN' : 'en'} messages={messages}>
        <LinkProvider component={RouterLink}>
          <LayerProvider toast={toast}>{children}</LayerProvider>
        </LinkProvider>
      </InternationalizationProvider>
    </Theme>
  );
}
