import { describe, expect, it } from 'vitest';
import { modKey } from './preferences';
import { kbdKeys, shortcutGroups, shortcutValues } from './shortcuts';

const sections = [{ label: 'Chat' }, { label: 'Agents' }, { label: 'Calendar' }];

describe('registered shortcuts', () => {
  it('groups them as the dialog does, each with a message id and its keys', () => {
    const groups = shortcutGroups(sections);
    expect(groups.map((group) => group.id)).toEqual(['everywhere', 'composer']);
    for (const group of groups) {
      for (const item of group.items) {
        expect(item.label, item.id).toMatch(/^shortcuts\./);
        expect(item.keys.length, item.id).toBeGreaterThan(0);
      }
    }
  });

  it('lists the ones the app registers, including save and Settings', () => {
    const everywhere = shortcutGroups(sections)[0].items;
    const byId = Object.fromEntries(everywhere.map((item) => [item.id, item.keys]));
    expect(byId.palette).toEqual([modKey, 'K']);
    expect(byId.save).toEqual([modKey, 'S']);
    expect(byId.settings).toEqual([modKey, ',']);
    expect(byId.sections).toEqual([modKey, '1–3']);
    expect(byId.list).toEqual(['?']);
  });

  it('has no two shortcuts on the same keys within a group', () => {
    for (const group of shortcutGroups(sections)) {
      const keys = group.items.map((item) => item.keys.join('+'));
      expect(new Set(keys).size, group.id).toBe(keys.length);
    }
  });

  it('names the first and last section for the "Go to" row', () => {
    expect(shortcutValues(sections)).toEqual({ first: 'Chat', last: 'Calendar' });
    expect(shortcutValues([])).toEqual({ first: '', last: '' });
  });
});

describe('kbdKeys', () => {
  it('turns the platform modifier into Astryx\'s `mod`, which <Kbd> draws as Ctrl or the command sign', () => {
    expect(kbdKeys([modKey, 'K'])).toBe('mod+K');
    expect(kbdKeys([modKey, '\\'])).toBe('mod+\\');
  });

  it('leaves other keys as they are, so glyphs such as the return sign still show', () => {
    expect(kbdKeys(['↵'])).toBe('↵');
    expect(kbdKeys(['⇧', '↵'])).toBe('⇧+↵');
  });
});
