import type { BoardCard } from './workspace-board.ts';
export const lifeKey = 'work:worktree-life:v1';
export function lifePreferences(raw: unknown) {
  const v = raw as { keep?: unknown; days?: Record<string, unknown> } | null;
  return {
    keep: Array.isArray(v?.keep) ? v.keep.filter((x): x is string => typeof x === 'string') : [],
    days: Object.fromEntries(
      Object.entries(v?.days ?? {}).filter(([, d]) => typeof d === 'number' && [7, 30, 90].includes(d)),
    ) as Record<string, number>,
  };
}
export function cleanupTargets(cards: BoardCard[]) {
  return cards.map(({ repository, id, removalKey }) => ({ repository: repository.path, id, removalKey }));
}
export function draftBlock(card: BoardCard, drafts: { path: string; kind: string }[]) {
  return drafts.some(
    (d) =>
      d.kind !== 'plugin' &&
      [card.path, card.registeredPath].some(
        (p) => p && (p === d.path || d.path.startsWith(p + '/') || d.path.startsWith(p + '\\')),
      ),
  )
    ? '请先处理恢复中心的未保存草稿'
    : undefined;
}
