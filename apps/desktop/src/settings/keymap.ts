import { isMac, modKey } from '../shell/preferences';
import { shortcutGroups } from '../shell/shortcuts';
import type { Section } from '../shell/Sidebar';

/**
 * The list on Settings › Keyboard (SettingsKeyboard board): five groups in two columns. A row appears only if the app
 * really handles the keys, so the page never promises a shortcut that does nothing. The board also lists Switch
 * light / dark (⇧⌘L), Previous message (↑), Use a skill (/), Attach files in chat (⌘U), Row menu (⇧F10), Rename (F2)
 * and Delete (⌫); none of those exists in the app yet, so they are left out until it does.
 *
 * Keys the `?` dialog shows too are read from shell/shortcuts.ts, so the two lists cannot drift apart.
 */
export type Platform = 'mac' | 'other';

export interface KeyRow { id: string; label: string; keys: string[]; values?: Record<string, string | number> }
export interface KeyGroup { id: string; title: string; rows: KeyRow[] }

export const platformOfDevice = (): Platform => (isMac ? 'mac' : 'other');

/** ⌘ on a Mac, Ctrl elsewhere: the board's note says ⌘ is Ctrl and ⌥ is Alt on Windows and Linux. */
const modFor = (platform: Platform) => (platform === 'mac' ? '⌘' : 'Ctrl');

export function keyboardColumns(sections: Pick<Section, 'label'>[], platform: Platform): [KeyGroup[], KeyGroup[]] {
  const mod = modFor(platform);
  const shared = new Map(shortcutGroups(sections).flatMap((group) => group.items).map((item) => [item.id, item]));
  /** The keys of a shortcut the shell owns, with the platform's modifier. */
  const shell = (id: string, label: string): KeyRow => {
    const item = shared.get(id);
    if (!item) throw new Error(`Unknown shortcut ${id}`);
    return { id, label, keys: item.keys.map((key) => (key === modKey ? mod : key)) };
  };
  const first = sections[0]?.label ?? '';
  const last = sections.at(-1)?.label ?? '';
  return [
    [
      {
        id: 'everywhere', title: 'st.keys.everywhere', rows: [
          shell('palette', 'shortcuts.palette'),
          // The board writes the range as one key with spaces around the dash.
          { ...shell('sections', 'shortcuts.sections'), keys: [mod, `1 – ${sections.length}`], values: { first, last } },
          shell('settings', 'st.key.settings'),
          { id: 'assistant', label: 'st.key.assistant', keys: [mod, 'J'] },
          shell('list', 'st.key.list'),
        ],
      },
      {
        id: 'editors', title: 'st.keys.editors', rows: [
          shell('save', 'st.key.save'),
          { id: 'confirm', label: 'st.key.confirm', keys: ['↵'] },
          { id: 'cancel', label: 'st.key.cancel', keys: ['Esc'] },
        ],
      },
      {
        id: 'calendar', title: 'st.keys.calendar', rows: [
          { id: 'newEvent', label: 'st.key.newEvent', keys: ['C'] },
          { id: 'today', label: 'st.key.today', keys: ['T'] },
          { id: 'views', label: 'st.key.views', keys: ['D', 'W', 'M', 'A'] },
          { id: 'range', label: 'st.key.range', keys: ['←', '→'] },
        ],
      },
    ],
    [
      {
        id: 'chat', title: 'st.keys.chat', rows: [
          shell('send', 'shortcuts.send'),
          shell('newLine', 'shortcuts.newLine'),
          shell('stop', 'shortcuts.stop'),
          shell('mention', 'shortcuts.mention'),
          { id: 'suggest', label: 'st.key.suggest', keys: ['↑', '↓', '↵'] },
          { id: 'saveEdit', label: 'st.key.saveEdit', keys: [mod, '↵'] },
        ],
      },
      {
        id: 'lists', title: 'st.keys.lists', rows: [
          { id: 'rows', label: 'st.key.rows', keys: ['↑', '↓'] },
          { id: 'open', label: 'st.key.open', keys: ['↵'] },
          shell('newItem', 'shortcuts.newItem'),
          shell('sidebar', 'shortcuts.sidebar'),
        ],
      },
    ],
  ];
}
