import { describe, expect, it } from 'vitest';
import { modKey } from '../shell/preferences';
import { shortcutGroups } from '../shell/shortcuts';
import { keyboardColumns, type KeyRow } from './keymap';

const sections = [{ label: 'Chat' }, { label: 'Agents' }, { label: 'Calendar' }];
const rowsOf = (platform: 'mac' | 'other') => keyboardColumns(sections, platform).flat().flatMap((group) => group.rows);
const byId = (rows: KeyRow[]) => Object.fromEntries(rows.map((row) => [row.id, row]));

describe('Settings › Keyboard list', () => {
  it('has the board’s five groups, three on the left and two on the right', () => {
    const [left, right] = keyboardColumns(sections, 'mac');
    expect(left.map((group) => group.id)).toEqual(['everywhere', 'editors', 'calendar']);
    expect(right.map((group) => group.id)).toEqual(['chat', 'lists']);
  });

  it('gives every row a label, at least one key, and an id of its own', () => {
    const rows = rowsOf('mac');
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    for (const row of rows) {
      expect(row.label, row.id).toMatch(/^(st\.key\.|shortcuts\.)/);
      expect(row.keys.length, row.id).toBeGreaterThan(0);
    }
  });

  it('writes ⌘ on a Mac and Ctrl on Windows and Linux, never both', () => {
    const mac = rowsOf('mac').flatMap((row) => row.keys);
    const other = rowsOf('other').flatMap((row) => row.keys);
    expect(mac).toContain('⌘');
    expect(mac).not.toContain('Ctrl');
    expect(other).toContain('Ctrl');
    expect(other).not.toContain('⌘');
    // The rest of the keys are the same on both.
    expect(other.filter((key) => key !== 'Ctrl').length).toBe(mac.filter((key) => key !== '⌘').length);
  });

  it('takes the keys of the rows the ? dialog shares from the shell list, so the two cannot disagree', () => {
    const shell = Object.fromEntries(shortcutGroups(sections).flatMap((group) => group.items).map((item) => [item.id, item.keys]));
    const rows = byId(rowsOf('mac'));
    const asMac = (keys: string[]) => keys.map((key) => (key === modKey ? '⌘' : key));
    for (const id of ['palette', 'newItem', 'save', 'sidebar', 'settings', 'list', 'send', 'newLine', 'stop', 'mention']) {
      expect(rows[id].keys, id).toEqual(asMac(shell[id]));
    }
  });

  it('writes the screen range as one key and names its first and last screen', () => {
    const row = byId(rowsOf('mac')).sections;
    expect(row.keys).toEqual(['⌘', '1 – 3']);
    expect(row.values).toEqual({ first: 'Chat', last: 'Calendar' });
  });

  it('lists only shortcuts the app handles', () => {
    const ids = rowsOf('mac').map((row) => row.id);
    // On the board but not built yet: they must not appear until they work.
    for (const missing of ['theme', 'previous', 'skill', 'attach', 'rowMenu', 'rename', 'delete']) expect(ids).not.toContain(missing);
    expect(ids).toHaveLength(22);
  });
});
