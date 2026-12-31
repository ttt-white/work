import { shortcutAction, shortcutKey } from '../../../shared/lib/keyboard-bindings.ts';
export type TabOrder = 'mru' | 'sequential';
type TabNavItem = { id: string; kind: 'file' | 'terminal' | 'chat' };
type Group<T extends TabNavItem> = {
  id: string;
  activeTabId: string | null;
  recentTabIds: readonly string[];
  tabs: readonly T[];
};
export type TabNavTarget<T extends TabNavItem = TabNavItem> = { groupId: string; tab: T };
export type TabIntent = { kind: 'recent' | 'same' | 'all' | 'terminal'; direction: -1 | 1 } | { kind: 'index'; index: number };

export function orderedTabs<T extends TabNavItem>(
  groups: readonly Group<T>[],
  activeGroupId: string,
  order: TabOrder,
  recency?: ReadonlyMap<string, number>,
) {
  const current = groups.find((group) => group.id === activeGroupId);
  const active = current?.activeTabId ?? null;
  const items = current ? groups.flatMap((group) => group.tabs.map((tab) => ({ tab, groupId: group.id }))) : [];
  if (current && order === 'mru') {
    const recent = recency ?? new Map(current.recentTabIds.map((id, i) => [id, i]));
    const rank = (id: string) => (id === active ? Infinity : (recent.get(id) ?? -1));
    items.sort((a, b) => rank(b.tab.id) - rank(a.tab.id));
  }
  return { items, active };
}

export function cycleTab<T extends TabNavItem>(entries: TabNavTarget<T>[], current: string | null, intent: TabIntent) {
  if (intent.kind === 'index') return entries[intent.index];
  const type = entries.find((row) => row.tab.id === current)?.tab.kind;
  const candidates =
    intent.kind === 'same'
      ? entries.filter((row) => row.tab.kind === type)
      : intent.kind === 'terminal'
        ? entries.filter((row) => row.tab.kind !== 'file')
        : entries;
  if (!candidates.length || (candidates.length === 1 && candidates[0]?.tab.id === current)) return;
  const index = candidates.findIndex((row) => row.tab.id === current);
  if (index < 0) return intent.direction > 0 ? candidates[0] : candidates.at(-1);
  return candidates[(index + intent.direction + candidates.length) % candidates.length];
}

export function tabNavigationIntent(e: KeyboardEvent, mac: boolean): TabIntent | null {
  const action = shortcutAction(e, mac, true);
  switch (action) {
    case 'recent-tab':
    case 'recent-reverse':
      return { kind: 'recent', direction: action === 'recent-tab' ? 1 : -1 };
    case 'previous-terminal':
    case 'next-terminal':
      return { kind: 'terminal', direction: action === 'next-terminal' ? 1 : -1 };
    case 'previous-same':
    case 'next-same':
      return { kind: 'same', direction: action === 'next-same' ? 1 : -1 };
    case 'previous-tab':
    case 'next-tab':
      return { kind: 'all', direction: action === 'next-tab' ? 1 : -1 };
    case 'tab-index':
      return { kind: 'index', index: Number(shortcutKey(e)?.at(-1)) - 1 };
    default:
      return null;
  }
}
export function switcherReleased(event: KeyboardEvent) {
  return (
    event.key === 'Control' ||
    /^Control(Left|Right)?$/.test(event.code) ||
    (!event.ctrlKey && (event.code === 'Tab' || event.key === 'Tab'))
  );
}
