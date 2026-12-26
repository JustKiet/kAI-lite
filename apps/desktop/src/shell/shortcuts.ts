import { modKey } from './preferences';
import type { Section } from './Sidebar';

/**
 * The keyboard shortcuts the app registers, grouped as the dialog on DialogsChat shows them. The `?` dialog and
 * Settings › Keyboard both read this list, so they cannot disagree. Labels are message ids.
 */
export interface Shortcut { id: string; label: string; keys: string[] }
export interface ShortcutGroup { id: string; title: string; items: Shortcut[] }

export function shortcutGroups(sections: Pick<Section, 'label'>[]): ShortcutGroup[] {
  return [
    {
      id: 'everywhere', title: 'shortcuts.everywhere', items: [
        { id: 'palette', label: 'shortcuts.palette', keys: [modKey, 'K'] },
        { id: 'sections', label: 'shortcuts.sections', keys: [modKey, `1–${sections.length}`] },
        { id: 'newItem', label: 'shortcuts.newItem', keys: [modKey, 'N'] },
        { id: 'save', label: 'shortcuts.save', keys: [modKey, 'S'] },
        { id: 'sidebar', label: 'shortcuts.sidebar', keys: [modKey, '\\'] },
        { id: 'settings', label: 'shortcuts.settings', keys: [modKey, ','] },
        { id: 'list', label: 'shortcuts.list', keys: ['?'] },
      ],
    },
    {
      id: 'composer', title: 'shortcuts.composer', items: [
        { id: 'send', label: 'shortcuts.send', keys: ['↵'] },
        { id: 'newLine', label: 'shortcuts.newLine', keys: ['⇧', '↵'] },
        { id: 'stop', label: 'shortcuts.stop', keys: ['Esc'] },
        { id: 'mention', label: 'shortcuts.mention', keys: ['@'] },
      ],
    },
  ];
}

/** The values a shortcut label may use: the first and last screen of "Go to {first} … {last}". */
export const shortcutValues = (sections: Pick<Section, 'label'>[]) => ({
  first: sections[0]?.label ?? '',
  last: sections.at(-1)?.label ?? '',
});

/**
 * A shortcut's keys as the string Astryx's <Kbd keys> takes: the platform's command key is `mod`, which Kbd writes as
 * Ctrl or the command symbol; every other key is shown as the shared list above writes it.
 */
export const kbdKeys = (keys: string[]) => keys.map((key) => (key === modKey ? 'mod' : key)).join('+');
