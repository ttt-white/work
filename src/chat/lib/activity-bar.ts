import type { RightSidebarTab } from '../store.tsx';

export type ActivityId = RightSidebarTab | `panel:${string}`;
export type ActivityPreferences = { side: boolean; order: ActivityId[] };
export const defaultActivityOrder: readonly RightSidebarTab[] = ['files', 'ai-vault', 'changes', 'search'];

export function activityPreferences(raw: unknown): ActivityPreferences {
  const saved = raw as Partial<ActivityPreferences> | null;
  const order: ActivityId[] = [];
  if (Array.isArray(saved?.order)) {
    for (const id of saved.order) {
      if (typeof id !== 'string' || order.includes(id)) continue;
      if (defaultActivityOrder.some((key) => key === id) || /^panel:[^/\s]+\/[^/\s]+$/.test(id)) order.push(id);
    }
  }
  // Insert missing built-ins beside their default neighbour. Retain the order
  // of all previously arranged buttons when importing an older preference.
  let after = 0;
  for (const id of defaultActivityOrder) {
    const index = order.indexOf(id);
    if (index === -1) order.splice(after++, 0, id);
    else after = index + 1;
  }
  return { side: saved?.side === true, order };
}

export function arrangeActivity(current: ActivityPreferences, available: ActivityId[]) {
  const items = new Set(available);
  const ordered = current.order.filter((id) => items.delete(id));
  return [...ordered, ...items];
}

// Keep the selected tab in the strip even when its saved position would put it in More.
export function partitionActivity(order: ActivityId[], active: ActivityId, slots: number) {
  if (order.length <= slots) return { visible: order, overflow: [] };
  const visible = order.slice(0, Math.max(1, slots - 1));
  if (!visible.includes(active) && order.includes(active)) visible[visible.length - 1] = active;
  const shown = new Set(visible);
  return { visible, overflow: order.filter((id) => !shown.has(id)) };
}

export function moveActivity(
  current: ActivityPreferences,
  from: ActivityId,
  to: ActivityId | undefined,
  visible: ActivityId[] = current.order,
  overflow: ActivityId[] = [],
) {
  const strip = [...visible];
  const start = strip.indexOf(from);
  const end = to && strip.indexOf(to);
  if (start < 0 || end === undefined || end < 0 || start === end) return current;
  strip.splice(start, 1);
  strip.splice(end, 0, from);
  // Only reorder visible entries. Keep slots belonging to hidden or unavailable plugins.
  const arranged = [...strip, ...overflow];
  const available = new Set(arranged);
  let index = 0;
  const order = [...new Set([...current.order, ...arranged])].map((id) => available.has(id) ? arranged[index++]! : id);
  return { ...current, order };
}
