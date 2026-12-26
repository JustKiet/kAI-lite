import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Kbd } from '@astryxdesign/core/Kbd';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useIntl } from 'react-intl';
import { useUntilExited } from './exit';
import { kbdKeys, shortcutGroups, shortcutValues } from './shortcuts';
import type { Section } from './Sidebar';
import { useShell } from './store';

/** Keyboard shortcuts. Opened with ? or from the menus. */
export function ShortcutsDialog({ sections }: { sections: Section[] }) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
  const open = useShell((state) => state.shortcutsOpen);
  const setOpen = useShell((state) => state.setShortcutsOpen);
  const mounted = useUntilExited(open);
  if (!mounted) return null;
  const groups = shortcutGroups(sections);
  return (
    <Dialog isOpen={open} onOpenChange={setOpen} width={440}>
      <Layout
        header={<DialogHeader title={t('keyboardShortcuts')} onOpenChange={setOpen} />}
        content={(
          <LayoutContent>
            <VStack gap={6}>
              {groups.map(({ id, title, items }) => (
                <VStack as="section" key={id} gap={2} aria-label={t(title)}>
                  <Heading level={5} accessibilityLevel={3} color="secondary">{t(title)}</Heading>
                  {items.map(({ id: item, label, keys }) => (
                    <HStack key={item} gap={3} vAlign="center" hAlign="between">
                      <Text>{t(label, shortcutValues(sections))}</Text>
                      <Kbd keys={kbdKeys(keys)} />
                    </HStack>
                  ))}
                </VStack>
              ))}
            </VStack>
          </LayoutContent>
        )}
      />
    </Dialog>
  );
}
