import { Card } from '@astryxdesign/core/Card';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useState } from 'react';
import { usePreferences, type MotionPreference, type TextSize, type ThemePreference } from '../shell/preferences';
import { Block, SettingsPage } from './parts';
import { useText } from './text';

/** The system's current light or dark setting, kept up to date. */
function useSystemDark() {
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return dark;
}

/**
 * The Astryx text type that writes the sample at each size (12, 14 and 17 px in the kai theme). The preview below uses
 * it, so the three choices can be compared before one is picked. Chat has to use the same mapping to match it.
 */
const SAMPLE_TYPE = { compact: 'supporting', default: 'body', large: 'large' } as const;

/**
 * Settings › Appearance. The choices live on this device only (shell/preferences.ts) and apply at once, so nothing is
 * sent to Identity.
 */
export function Appearance() {
  const t = useText();
  const systemDark = useSystemDark();
  const theme = usePreferences((state) => state.theme);
  const setTheme = usePreferences((state) => state.setTheme);
  const transparency = usePreferences((state) => state.transparency);
  const setTransparency = usePreferences((state) => state.setTransparency);
  const textSize = usePreferences((state) => state.textSize);
  const setTextSize = usePreferences((state) => state.setTextSize);
  const motion = usePreferences((state) => state.motion);
  const setMotion = usePreferences((state) => state.setMotion);
  const sidebarOpen = usePreferences((state) => state.sidebarOpen);
  const setSidebarOpen = usePreferences((state) => state.setSidebarOpen);
  const sample = SAMPLE_TYPE[textSize];

  return (
    <SettingsPage title={t('st.appearance')} text={t('st.appearance.text')}>
      <Block first title={t('st.theme')}>
        <RadioList label={t('st.theme')} isLabelHidden value={theme} onChange={(value) => setTheme(value as ThemePreference)}>
          <RadioListItem value="light" label={t('st.theme.light')} />
          <RadioListItem value="dark" label={t('st.theme.dark')} />
          <RadioListItem value="system" label={t('st.theme.system')}
            description={t('st.theme.system.sub', { theme: t(systemDark ? 'st.theme.dark' : 'st.theme.light') })} />
        </RadioList>
      </Block>

      <Block title={t('st.glass')} description={t('st.glass.text')}>
        <Switch label={t('st.glass.reduce')} description={t('st.glass.note')} value={transparency === 'reduce'}
          labelPosition="start" labelSpacing="spread" onChange={(on) => setTransparency(on ? 'reduce' : 'default')} />
      </Block>

      <Block title={t('st.size')} description={t('st.size.text')}>
        <VStack gap={4}>
          <SegmentedControl label={t('st.size')} value={textSize} onChange={(value) => setTextSize(value as TextSize)}>
            <SegmentedControlItem value="compact" label={t('st.size.compact')} />
            <SegmentedControlItem value="default" label={t('st.size.default')} />
            <SegmentedControlItem value="large" label={t('st.size.large')} />
          </SegmentedControl>
          <Card variant="muted" padding={4} role="group" aria-label={t('st.preview')}>
            <VStack gap={1}>
              <Text type={sample} weight="semibold" color="primary">{t('st.preview.title')}</Text>
              <Text type={sample} color="primary">{t('st.preview.body')}</Text>
            </VStack>
          </Card>
        </VStack>
      </Block>

      <Block title={t('st.motion')} description={t('st.motion.text')}>
        <RadioList label={t('st.motion')} isLabelHidden value={motion} onChange={(value) => setMotion(value as MotionPreference)}>
          <RadioListItem value="follow" label={t('st.motion.follow')} description={t('st.motion.follow.sub')} />
          <RadioListItem value="reduce" label={t('st.motion.reduce')} description={t('st.motion.reduce.sub')} />
        </RadioList>
      </Block>

      <Block title={t('st.sidebar')} description={t('st.sidebar.text')}>
        <Switch label={t('st.sidebar.show')} value={sidebarOpen} labelPosition="start" labelSpacing="spread" onChange={setSidebarOpen} />
      </Block>
    </SettingsPage>
  );
}
