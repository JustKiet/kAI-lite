import { Grid } from '@astryxdesign/core/Grid';
import { Kbd } from '@astryxdesign/core/Kbd';
import { List, ListItem } from '@astryxdesign/core/List';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import type { Section } from '../shell/Sidebar';
import { keyboardColumns, platformOfDevice, type Platform } from './keymap';
import { Block, SettingsPage } from './parts';
import { useText } from './text';

/**
 * Settings › Keyboard: every shortcut in one list. It is read-only. The toggle only changes how the keys are written
 * (⌘ or Ctrl); the app itself always follows the real platform.
 */
export function Keyboard({ sections }: { sections: Section[] }) {
  const t = useText();
  const [platform, setPlatform] = useState<Platform>(platformOfDevice);
  const columns = keyboardColumns(sections, platform);
  return (
    <SettingsPage title={t('st.keyboard')} text={t('st.keyboard.text')} wide>
      <HStack gap={4} vAlign="center" wrap="wrap">
        <SegmentedControl label={t('st.keys.platform')} value={platform} onChange={(value) => setPlatform(value as Platform)}>
          <SegmentedControlItem value="mac" label={t('st.keys.mac')} />
          <SegmentedControlItem value="other" label={t('st.keys.other')} />
        </SegmentedControl>
        <Text type="supporting" color="secondary">{t('st.keys.note')}</Text>
      </HStack>
      <Grid columns={{ minWidth: 320, max: 2 }} gap={8}>
        {columns.map((groups, index) => (
          <VStack key={index} gap={6}>
            {groups.map(({ id, title, rows }) => (
              <Block first key={id} title={t(title)}>
                <List edge="outset">
                  {rows.map(({ id: row, label, keys, values }) => (
                    <ListItem key={row} itemKey={row} label={t(label, values)} endContent={<Kbd keys={keys.join('+')} />} />
                  ))}
                </List>
              </Block>
            ))}
          </VStack>
        ))}
      </Grid>
    </SettingsPage>
  );
}
