import type { RailPanel } from '../plugins/model.ts';

export const railDestinations = [
  { id: 'automations', setting: 'showAutomations', label: '自动化' },
  { id: 'plugins', setting: 'showPlugins', label: '插件' },
] as const;
export type RailDestination = (typeof railDestinations)[number] | RailPanel;
export type SidebarBody = 'workspaces' | 'activity';
const builtins = ['workspaces', 'activity', ...railDestinations.map((row) => row.id)];
export type RailPreferences = Record<
  (typeof railDestinations)[number]['setting'] | 'autoHide' | 'showActivity' | 'showBoard',
  boolean
> & { order: string[] };
export function readRail(raw: unknown): RailPreferences {
  const stored = raw as Partial<RailPreferences> | null;
  const order = Array.isArray(stored?.order)
    ? stored.order.filter((id) => typeof id === 'string' && (builtins.includes(id) || id.startsWith('panel:')))
    : [];
  return {
    order: [...new Set(order)],
    autoHide: stored?.autoHide === true,
    showBoard: stored?.showBoard !== false,
    showActivity: stored?.showActivity !== false,
    showAutomations: stored?.showAutomations !== false,
    showPlugins: stored?.showPlugins !== false,
  };
}

// Keep hidden buttons and temporarily unavailable plugin pages in the saved order.
function railOrder(preferences: RailPreferences, panels: RailPanel[]) {
  return [...new Set([...preferences.order, ...builtins, ...panels.map((panel) => panel.id)])];
}

export function moveRail(preferences: RailPreferences, panels: RailPanel[], from: string, to: string): RailPreferences {
  const order = railOrder(preferences, panels);
  const start = order.indexOf(from);
  const end = order.indexOf(to);
  if (start < 0 || end < 0 || start === end) return preferences;
  order.splice(start, 1);
  order.splice(end, 0, from);
  return { ...preferences, order };
}

export function partitionRail(
  preferences: RailPreferences,
  height: number,
  reveal: boolean,
  board: boolean,
  desktop = true,
  plugins = desktop,
  panels: RailPanel[] = [],
) {
  const pages = new Map<string, RailDestination>();
  for (const row of railDestinations) {
    if (desktop && (row.id !== 'plugins' || plugins) && preferences[row.setting]) pages.set(row.id, row);
  }
  if (desktop && plugins) {
    for (const panel of panels) pages.set(panel.id, panel);
  }
  const room = Math.max(0, Math.floor(height / 42) - 3 - Number(reveal) - Number(board) - Number(preferences.showActivity));
  const primary: (SidebarBody | RailDestination)[] = [];
  const shown: RailDestination[] = [];
  const folded: RailDestination[] = [];
  for (const id of railOrder(preferences, panels)) {
    if (id === 'workspaces' || (id === 'activity' && preferences.showActivity)) {
      primary.push(id);
      continue;
    }
    const row = pages.get(id);
    if (!row) continue;
    if (shown.length < room) {
      shown.push(row);
      primary.push(row);
    } else folded.push(row);
  }
  const items: string[] = [
    ...primary.map((row) => (typeof row === 'string' ? row : row.id)),
    folded.length ? 'more' : 'customize',
    ...(reveal ? ['revealCurrent'] : []),
    ...(board ? ['workspaceBoard'] : []),
    'account',
  ];
  return { primary, shown, folded, items };
}
