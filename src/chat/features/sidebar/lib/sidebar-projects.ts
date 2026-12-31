import { visibilityOptions, type WorktreeVisibility } from './sidebar-worktrees.ts';
import { sidebarView } from './sidebar-sections.ts';
import type { BoardCard, BoardProject } from '../../workspace/lib/workspace-board.ts';

export type SidebarRow = BoardProject & { id: string; tree?: BoardCard; project: BoardProject };
export function projectRows(
  project: BoardProject,
  root: BoardCard | undefined,
  cards: readonly BoardCard[],
  query: string,
  names: Record<string, string>,
): SidebarRow[] {
  const rows: SidebarRow[] = [{ ...project, id: root?.id ?? project.path, project, ...(root ? { tree: root } : {}) }];
  for (const tree of cards) {
    if (tree.id === root?.id) continue;
    rows.push({ project, tree, id: tree.id, path: tree.registeredPath ?? tree.path, branch: tree.branch, name: tree.name });
  }
  // Match the same projection used for rendering. A project alias matches the
  // whole project; a card alias or branch only reveals the card that owns it.
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return rows;
  return rows.filter((row) => {
    const alias = names[row.id] ?? (row.path === project.path ? names[project.path] : '');
    const haystack = `${project.name} ${row.name} ${row.path} ${row.branch} ${row.tree?.path ?? ''} ${alias ?? ''}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function setWorkspaceRead(ids: ReadonlySet<string>, targets: readonly string[], read: boolean) {
  if (!targets.some((id) => ids.has(id) === read)) return ids;
  const next = new Set(ids);
  for (const id of targets) {
    if (read) next.delete(id);
    else next.add(id);
  }
  return next;
}

export function cycleWorkspace<T extends { path: string }>(rows: readonly T[], anchor: string, step: 1 | -1) {
  if (!rows.length) return undefined;
  const index = rows.findIndex((row) => row.path === anchor);
  if (index === -1) return step === 1 ? rows[0] : rows.at(-1);
  return rows[(index + step + rows.length) % rows.length];
}

export function orderBefore(order: string[], moved: string, target: string, after: boolean) {
  if (moved === target || !order.includes(target) || !order.includes(moved)) return order;
  const next = order.filter((id) => id !== moved);
  next.splice(next.indexOf(target) + Number(after), 0, moved);
  return next;
}

export function sidebarPreferences(value: unknown) {
  const saved = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const ids = (input: unknown): string[] =>
    Array.isArray(input) ? [...new Set(input.filter((id): id is string => typeof id === 'string' && !!id))].slice(0, 4000) : [];
  const names: Record<string, string> = Object.fromEntries(
    Object.entries(saved['names'] && typeof saved['names'] === 'object' ? saved['names'] : {}).filter(
      ([, name]) => typeof name === 'string' && name.length <= 120,
    ),
  );
  return {
    view: sidebarView(saved['view']),
    collapsed: ids(saved['collapsed']),
    expanded: ids(saved['expanded']),
    order: ids(saved['order']),
    sectionCollapsed: saved['sectionCollapsed'] === true,
    names,
    unread: ids(saved['unread']),
  };
}

export const sidebarLayoutKey = 'work:sidebar-layout:v1';
export const projectMetaKey = 'work-sidebar-project-meta';
export type SidebarProjectMeta = {
  hidden?: boolean | undefined;
  hiddenAt?: number | undefined;
  visibility?: WorktreeVisibility | undefined;
  icon?: string | undefined;
  emoji?: string | undefined;
  image?: string | undefined;
  group?: string | undefined;
  status?: string | undefined;
  displayName?: string | undefined;
  monogram?: string | undefined;
  color?: string | undefined;
};
export type SidebarProjectMetaMap = Record<string, SidebarProjectMeta>;
export function projectMetadata(raw: unknown): SidebarProjectMetaMap {
  const result: SidebarProjectMetaMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [path, meta] of Object.entries(raw)) {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || Object.hasOwn(Object.prototype, path)) continue;
    const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 120) || undefined : undefined);
    result[path] = {
      hidden: meta.hidden === true,
      hiddenAt: typeof meta.hiddenAt === 'number' ? meta.hiddenAt : undefined,
      visibility: meta.visibility ? visibilityOptions(meta.visibility) : undefined,
      icon: text(meta.icon),
      emoji: text(meta.emoji),
      image:
        typeof meta.image === 'string' &&
        meta.image.length <= 400 * 1024 &&
        /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(meta.image)
          ? meta.image
          : undefined,
      group: text(meta.group),
      status: text(meta.status),
      displayName: text(meta.displayName),
      monogram: text(meta.monogram),
      color: typeof meta.color === 'string' && /^#[0-9a-f]{6}$/i.test(meta.color) ? meta.color : undefined,
    };
  }
  return result;
}

export function projectNameFor(path: string, recent: { path: string; name: string }[]): string {
  const match = recent.find((row) => row.path === path);
  if (match?.name) return match.name;
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function formatCompactTime(timestamp: number): string {
  if (!timestamp) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return '现在';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}分`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}小时`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}天`;
  return `${Math.floor(days / 30)}月`;
}
