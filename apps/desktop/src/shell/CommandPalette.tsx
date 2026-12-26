import {
  CommandPalette as Palette,
  CommandPaletteFooter,
  CommandPaletteInput,
  useCommandPaletteContext,
} from '@astryxdesign/core/CommandPalette';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { Kbd } from '@astryxdesign/core/Kbd';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import type { SearchableItem, SearchSource } from '@astryxdesign/core/Typeahead';
import { useQuery } from '@tanstack/react-query';
import {
  Bot, Eye, FileText, Keyboard, MessageSquare, Plus, Settings, Sun, Upload, type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useIntl } from 'react-intl';
import { useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { conversationsKey, isRunning, type ChatRuns } from '../chat/runs';
import type { Client, Conversation } from '../platform/client';
import type { Management } from './HistoryDialogs';
import { useUntilExited } from './exit';
import { isMod, modKey, usePreferences } from './preferences';
import { kbdKeys } from './shortcuts';
import type { Section } from './Sidebar';
import { leaveHeld, useShell } from './store';

type Scope = 'all' | 'chats' | 'agents' | 'documents' | 'commands';
const scopes: Scope[] = ['all', 'chats', 'agents', 'documents', 'commands'];

/** A thing to do with a result, offered in the Actions menu (⌘↵). */
interface Action { id: string; label: string; keys?: string; danger?: boolean; run: () => void }

/** What a result carries in Astryx's `auxiliaryData`. */
interface Entry {
  /** The heading Astryx groups the results under. */
  group: string;
  scope: Exclude<Scope, 'all'> | 'suggestions';
  title: string;
  description?: string;
  kind: string;
  icon: LucideIcon;
  keys?: string[];
  run: () => void;
  actions?: Action[];
}

type Result = SearchableItem<Entry>;

const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase();

function useText() {
  const intl = useIntl();
  return (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
}

/**
 * Search and commands (⌘K): Astryx's CommandPalette with the app's results. It keeps the scopes (Tab cycles them),
 * the groups, diacritic-blind search and the per-result Actions menu (⌘↵). Management dialogs open through `onManage`.
 */
export function CommandPalette({ client, runs, sections, onManage }: {
  client: Client; runs: ChatRuns; sections: Section[]; onManage: (item: Management) => void;
}) {
  const intl = useIntl();
  const t = useText();
  const navigate = useNavigate();
  const open = useShell((state) => state.paletteOpen);
  const setOpen = useShell((state) => state.setPaletteOpen);
  const setShortcutsOpen = useShell((state) => state.setShortcutsOpen);
  const theme = usePreferences((state) => state.theme);
  const setTheme = usePreferences((state) => state.setTheme);
  const transparency = usePreferences((state) => state.transparency);
  const setTransparency = usePreferences((state) => state.setTransparency);
  // Only the set of chats that are replying matters here, so a streaming token does not rebuild the results.
  const replying = useStore(runs.store, (live) => Object.keys(live).filter((id) => isRunning(live[id])).sort().join(','));
  const [scope, setScope] = useState<Scope>('all');
  const [actionsOpen, setActionsOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hasDocuments = sections.some((section) => section.id === 'documents');
  const mounted = useUntilExited(open);

  const chats = useQuery({ queryKey: conversationsKey, queryFn: client.conversations, enabled: open });
  const agents = useQuery({ queryKey: ['palette', 'agents'], queryFn: client.agents, staleTime: 30_000, enabled: open });
  const documents = useQuery({ queryKey: ['palette', 'documents'], queryFn: () => client.documentList(), staleTime: 30_000,
    enabled: open && hasDocuments });

  useEffect(() => {
    if (!open) { setScope('all'); setActionsOpen(false); }
  }, [open]);

  const { results, entries } = useMemo(() => {
    const busy = new Set(replying ? replying.split(',') : []);
    const go = (path: string) => () => { if (!leaveHeld(path)) navigate(path); };
    const result = (id: string, item: Omit<Entry, 'group'>): Result => {
      const text = `${item.title} ${item.description ?? ''}`.trim();
      // Astryx narrows the previous results by `label` while a search runs, so it carries both spellings.
      return { id, label: `${text} ${normalize(text)}`, auxiliaryData: { ...item, group: t(`palette.group.${item.scope}`) } };
    };
    const chatResult = (thread: Conversation) => {
      const path = `/chat/${encodeURIComponent(thread.id)}`;
      return result(`chat:${thread.id}`, {
        scope: 'chats', title: thread.title || t('newChat'),
        description: thread.active_run || busy.has(thread.id) ? t('replying') : undefined,
        kind: t('palette.kind.chat'), icon: MessageSquare, run: go(path),
        actions: [
          { id: 'open', label: t('palette.open'), keys: 'enter', run: go(path) },
          { id: 'rename', label: t('renameChat'), run: () => onManage({ action: 'renameChat', thread }) },
          { id: 'move', label: t('moveChat'), run: () => onManage({ action: 'moveChat', thread }) },
          { id: 'delete', label: t('deleteChatAction'), danger: true, run: () => onManage({ action: 'deleteChat', thread }) },
        ],
      });
    };
    const command = (id: string, item: Omit<Entry, 'group' | 'scope' | 'kind'> & { kind?: string; scope?: Entry['scope'] }) =>
      result(id, { scope: 'commands', kind: t('palette.kind.command'), ...item });
    const suggestions: Result[] = [
      command('new-chat', { scope: 'suggestions', title: t('newChat'), description: t('palette.newChatHint'),
        icon: Plus, keys: [modKey, 'N'], run: go('/chat') }),
      ...(hasDocuments ? [command('upload', { scope: 'suggestions', title: t('palette.upload'),
        description: t('palette.uploadHint'), icon: Upload, run: go('/documents/upload') })] : []),
      ...(sections.some((section) => section.id === 'agents') ? [command('new-agent', { scope: 'suggestions',
        title: t('palette.newAgent'), description: t('palette.newAgentHint'), icon: Bot, run: go('/agents/new') })] : []),
    ];
    const commands: Result[] = [
      command('theme', { title: t('palette.toggleTheme'), description: t('palette.toggleThemeHint'), icon: Sun,
        run: () => setTheme(theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system') }),
      command('transparency', { title: t('palette.reduceTransparency'), description: t('palette.reduceTransparencyHint'),
        kind: t('palette.kind.setting'), icon: Eye, run: () => setTransparency(transparency === 'reduce' ? 'default' : 'reduce') }),
      command('shortcuts', { title: t('keyboardShortcuts'), description: t('palette.shortcutsHint'), icon: Keyboard,
        keys: ['?'], run: () => setShortcutsOpen(true) }),
      ...sections.map((section, index) => command(`go:${section.id}`, { title: t('palette.goTo', { name: section.label }),
        icon: section.icon, keys: [modKey, String(index + 1)], run: go(section.path) })),
      command('go:settings', { title: t('palette.goTo', { name: t('settings') }), icon: Settings, keys: [modKey, ','],
        run: go('/settings') }),
    ];
    const agentResults = (agents.data ?? []).map((agent) => {
      const path = `/agents/${encodeURIComponent(agent.id)}`;
      return result(`agent:${agent.id}`, {
        scope: 'agents', title: agent.name, description: agent.description ?? undefined, kind: t('palette.kind.agent'),
        icon: Bot, run: go(path),
        actions: [
          { id: 'open', label: t('palette.open'), keys: 'enter', run: go(path) },
          { id: 'chat', label: t('palette.chatWith'), run: go(`/chat?agent=${encodeURIComponent(agent.id)}`) },
        ],
      });
    });
    const documentResults = (documents.data ?? []).map((document) => result(`document:${document.id}`, {
      scope: 'documents', title: document.title || document.original_filename, description: document.original_filename,
      kind: t('palette.kind.document'), icon: FileText, run: go(`/documents/${encodeURIComponent(document.id)}`),
    }));
    const all = [...suggestions, ...(chats.data ?? []).map(chatResult), ...agentResults, ...documentResults, ...commands];
    return { results: all, entries: new Map(all.map((item) => [item.id, item.auxiliaryData as Entry])) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chats.data, agents.data, documents.data, replying, sections, theme, transparency, intl]);

  const source = useMemo<SearchSource<Result>>(() => {
    const rank = (query: string) => {
      const needle = normalize(query.trim());
      return results.filter(({ auxiliaryData: item }) => {
        if (!item) return false;
        if (scope !== 'all' && item.scope !== scope) return false;
        if (!needle) return scope !== 'all' || item.scope !== 'documents';
        if (item.scope === 'suggestions') return false;
        return normalize(`${item.title} ${item.description ?? ''}`).includes(needle);
      }).slice(0, needle ? 60 : 40);
    };
    return { bootstrap: () => rank(''), search: rank };
  }, [results, scope]);

  // The palette is mounted while it is open (and for its exit), so a closed one leaves no hidden text in the page.
  if (!mounted) return null;
  return (
    <Palette
      isOpen={open}
      onOpenChange={setOpen}
      searchSource={source}
      onValueChange={(id) => entries.get(id)?.run()}
      renderItem={(item) => (item.auxiliaryData ? <Row entry={item.auxiliaryData} /> : item.label)}
      input={<PaletteInput inputRef={input} scope={scope} onScope={setScope} entries={entries} onActions={() => setActionsOpen(true)} />}
      footer={<PaletteFooter inputRef={input} entries={entries} actionsOpen={actionsOpen} onActionsOpenChange={setActionsOpen} close={() => setOpen(false)} />}
      emptySearchText={<NoResults />}
      emptyBootstrapText={<NoResults />}
    />
  );
}

function Row({ entry }: { entry: Entry }) {
  return (
    <HStack gap={3} vAlign="center" width="100%">
      <Icon icon={entry.icon} />
      <StackItem size="fill">
        <VStack gap={0}>
          <Text maxLines={1}>{entry.title}</Text>
          {entry.description && <Text type="supporting" size="sm" maxLines={1}>{entry.description}</Text>}
        </VStack>
      </StackItem>
      <Text type="supporting" size="sm">{entry.kind}</Text>
      {entry.keys && <Kbd keys={kbdKeys(entry.keys)} />}
    </HStack>
  );
}

function NoResults() {
  const t = useText();
  const query = useCommandPaletteContext()?.search.trim();
  return (
    <VStack gap={1} hAlign="center">
      <Text weight="semibold">{query ? t('palette.noResults', { query }) : t('palette.nothing')}</Text>
      <Text type="supporting" size="sm">{t('palette.noResultsHint')}</Text>
    </VStack>
  );
}

/** The search field and the scopes under it. Tab and Shift+Tab cycle the scopes; ⌘↵ opens the Actions menu. */
function PaletteInput({ inputRef, scope, onScope, entries, onActions }: {
  inputRef: RefObject<HTMLInputElement | null>; scope: Scope; onScope: (scope: Scope) => void;
  entries: Map<string, Entry>; onActions: () => void;
}) {
  const t = useText();
  const palette = useCommandPaletteContext();
  const count = palette?.selectableItems.length ?? 0;
  const highlighted = palette?.highlightedIndex ?? -1;
  const highlight = palette?.setHighlightedIndex;
  const current = entries.get(palette?.selectableItems[highlighted]?.value ?? '');

  // Astryx highlights nothing until an arrow key is pressed; here the first result is ready for Enter, as before.
  useEffect(() => {
    if (count > 0 && (highlighted < 0 || highlighted >= count)) highlight?.(0);
  }, [count, highlighted, highlight]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Tab') {
      event.preventDefault();
      const step = event.shiftKey ? -1 : 1;
      onScope(scopes[(scopes.indexOf(scope) + step + scopes.length) % scopes.length]);
    } else if (event.key === 'Enter' && isMod(event.nativeEvent)) {
      event.preventDefault();
      if (current?.actions?.length) onActions();
    }
  }

  return (
    <VStack>
      <CommandPaletteInput
        ref={inputRef}
        label={t('palette.label')}
        placeholder={t('palette.placeholder')}
        endContent={<Kbd keys="esc" />}
        onKeyDown={onKeyDown}
      />
      <HStack paddingInline={3} paddingBlockEnd={2}>
        <SegmentedControl
          label={t('palette.filter')}
          size="sm"
          value={scope}
          onChange={(value) => { onScope(value as Scope); inputRef.current?.focus(); }}>
          {scopes.map((value) => <SegmentedControlItem key={value} value={value} label={t(`palette.scope.${value}`)} />)}
        </SegmentedControl>
      </HStack>
    </VStack>
  );
}

/** The result count, what Enter will do, and the Actions menu for the highlighted result. */
function PaletteFooter({ inputRef, entries, actionsOpen, onActionsOpenChange, close }: {
  inputRef: RefObject<HTMLInputElement | null>; entries: Map<string, Entry>; actionsOpen: boolean;
  onActionsOpenChange: (open: boolean) => void; close: () => void;
}) {
  const t = useText();
  const palette = useCommandPaletteContext();
  const count = palette?.selectableItems.length ?? 0;
  const current = entries.get(palette?.selectableItems[palette.highlightedIndex]?.value ?? '');
  const actions = current?.actions ?? [];
  return (
    <CommandPaletteFooter>
      <HStack gap={3} vAlign="center" width="100%">
        <StackItem size="fill">
          <Text type="supporting" size="sm">{t('palette.count', { count })}</Text>
        </StackItem>
        {count > 0 && (
          <HStack gap={1} vAlign="center">
            <Text type="supporting" size="sm">
              {t(current?.scope === 'commands' || current?.scope === 'suggestions' ? 'palette.run' : 'palette.open')}
            </Text>
            <Kbd keys="enter" />
          </HStack>
        )}
        <DropdownMenu
          button={{ label: t('palette.actions'), variant: 'ghost', size: 'sm', isDisabled: actions.length === 0,
            endContent: <Kbd keys="mod+enter" /> }}
          hasChevron={false}
          placement="above"
          alignment="end"
          isMenuOpen={actionsOpen}
          onOpenChange={(next) => {
            onActionsOpenChange(next);
            if (!next) setTimeout(() => inputRef.current?.focus(), 0);
          }}
          items={actions.map((action) => ({
            label: action.label,
            ...(action.danger ? { variant: 'destructive' as const } : {}),
            ...(action.keys ? { endContent: <Kbd keys={action.keys} /> } : {}),
            onClick: () => { close(); action.run(); },
          }))}
        />
      </HStack>
    </CommandPaletteFooter>
  );
}
