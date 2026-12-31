import type { GitWorktree, WorkspaceBoard, WorkspaceColumn } from '../../../../mygo.ts';

export const columnWidth = (width: number) => (Number.isFinite(width) ? Math.min(520, Math.max(220, Math.round(width))) : 308);
export type BoardProject = { path: string; name: string; branch: string };
export type BoardCard = GitWorktree & { repository: BoardProject; registeredPath?: string };
export type BoardSelection = { ids: Set<string>; anchor: string | null };
export const emptySelection = (): BoardSelection => ({ ids: new Set(), anchor: null });

// A linked worktree becomes a registered directory on first open. Keep its
// original repository as the group and render its stable Git identity once.
export function projectCards(projects: BoardProject[], boards: WorkspaceBoard[]) {
  const registered = new Map(projects.map((project) => [project.path, project]));
  const names = new Map(
    boards.filter((board) => registered.has(board.repositoryPath)).map((board) => [board.rootPath, board.repositoryPath]),
  );
  const cards = new Map<string, BoardCard>();
  const byPath = new Map<string, BoardCard>();
  for (const board of boards) {
    if (!registered.has(board.repositoryPath)) continue;
    const primary = board.worktrees.find((tree) => tree.primary);
    const repository =
      registered.get((primary && (names.get(primary.path) ?? primary.path)) || '') ?? registered.get(board.repositoryPath);
    if (!repository) continue;
    for (const tree of board.worktrees) {
      if (cards.has(tree.id)) continue;
      const registeredPath = names.get(tree.path) ?? (registered.has(tree.path) ? tree.path : undefined);
      const card = { ...tree, repository, ...(registeredPath ? { registeredPath } : {}) };
      cards.set(tree.id, card);
      if (registeredPath) byPath.set(registeredPath, card);
    }
  }
  return { cards: [...cards.values()], byPath };
}

export function matchesCard(card: BoardCard, query: string) {
  const haystack = `${card.repository.name} ${card.path} ${card.name} ${card.branch}`.toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((token) => haystack.includes(token));
}

export function selectCards(
  previous: BoardSelection,
  visible: string[],
  id: string,
  intent: 'toggle' | 'range' | 'replace',
): BoardSelection {
  if (intent === 'toggle') {
    const ids = new Set(previous.ids);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    return { ids, anchor: id };
  }
  if (intent === 'range' && previous.anchor) {
    const anchor = visible.includes(previous.anchor) ? previous.anchor : visible.find((key) => previous.ids.has(key));
    const from = anchor ? visible.indexOf(anchor) : -1;
    const to = visible.indexOf(id);
    if (anchor && from >= 0 && to >= 0)
      return { ids: new Set(visible.slice(Math.min(from, to), Math.max(from, to) + 1)), anchor };
  }
  return { ids: new Set([id]), anchor: id };
}

export function pruneCards(selection: BoardSelection, cards: BoardCard[]) {
  if (!selection.ids.size && selection.anchor === null) return selection;
  const available = new Set(cards.map((card) => card.id));
  const ids = new Set([...selection.ids].filter((id) => available.has(id)));
  const anchor = selection.anchor && available.has(selection.anchor) ? selection.anchor : (ids.values().next().value ?? null);
  return ids.size === selection.ids.size && anchor === selection.anchor ? selection : { ids, anchor };
}

export function actionCards(visible: BoardCard[], selection: BoardSelection, target: BoardCard) {
  return selection.ids.has(target.id) ? visible.filter((card) => selection.ids.has(card.id)) : [target];
}

export function removalBlock(card: BoardCard) {
  if (card.primary) return '主工作树不可移除';
  if (card.current) return '窗口正在使用此工作树';
  if (card.repository.path === card.registeredPath) return '请先打开主仓库';
  if (card.locked) return '工作树已锁定';
  if (card.dirty) return '工作树有未提交的更改';
  if (!card.removalKey) return '无法确认工作树身份';
  return undefined;
}

export function removalPlan(items: BoardCard[]) {
  // A primary checkout isn't a Git removal target, even in a multi-selection.
  const depth = (card: BoardCard) => card.path.split(/[\\/]/).length;
  return items.filter((item) => !item.primary).sort((a, b) => depth(b) - depth(a));
}

export function removalIssue(targets: BoardCard[], cards: BoardCard[], block: (card: BoardCard) => string | undefined) {
  if (!targets.length) return '主工作树不可移除';
  const current = new Map(cards.map((card) => [card.id, card]));
  for (const target of targets) {
    const latest = current.get(target.id);
    if (
      !latest ||
      latest.removalKey !== target.removalKey ||
      latest.path !== target.path ||
      latest.repository.path !== target.repository.path ||
      latest.branch !== target.branch ||
      latest.detached !== target.detached
    )
      return '工作树已变化，请刷新后重试';
    const issue = block(latest);
    if (issue) return targets.length > 1 ? `${latest.name}：${issue}` : issue;
  }
  return undefined;
}

export type BoardPreferences = { width: number; pinned: string[]; order: string[] };
const uniqueIds = (value: unknown) =>
  Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))] : [];
export function boardPreferences(value?: Partial<BoardPreferences> | null): BoardPreferences {
  return { width: columnWidth(value?.width ?? 308), pinned: uniqueIds(value?.pinned), order: uniqueIds(value?.order) };
}

export function newColumn(columns: WorkspaceColumn[]): WorkspaceColumn {
  const number = columns.length + 1;
  const seed = `status-${number}`;
  let id = seed;
  for (let suffix = 2; columns.some((column) => column.id === id); suffix++) id = `${seed}-${suffix}`;
  return { id, label: `状态 ${number}`, color: 'neutral', icon: 'circle-dot' };
}

export function orderedCards(cards: BoardCard[], order: string[]) {
  if (!order.length) return cards;
  const rank = new Map(order.map((id, index) => [id, index]));
  return cards.slice().sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
}

// Translate a drop in a filtered lane without losing hidden cards. A tail
// drop goes just after the last visible row, or at the end of an empty lane.
export function dropOrder(
  cards: BoardCard[],
  rendered: BoardCard[],
  dragged: BoardCard[],
  status: string,
  index: number,
  previous: string[],
) {
  const full = cards.filter((card) => card.status === status).map((card) => card.id);
  const shown = rendered.filter((card) => card.status === status);
  const before = shown[index];
  const last = shown.at(-1);
  const position = before ? full.indexOf(before.id) : last ? full.indexOf(last.id) + 1 : full.length;
  const ids = dragged.map((card) => card.id);
  const moving = new Set(ids);
  const retained = (id: string) => !moving.has(id);
  const lane = [...full.slice(0, position).filter(retained), ...ids, ...full.slice(position).filter(retained)];
  if (lane.length === full.length && lane.every((id, i) => id === full[i])) return previous;
  return [...new Set([...lane, ...cards.map((card) => card.id), ...previous])];
}
