import type { BoardCard } from '../../workspace/lib/workspace-board.ts';
import type { SidebarEntry, SidebarSection } from './sidebar-sections.ts';

export const worktreeDetailsKey = 'work:worktree-details:v1';
export type WorktreeDetail = {
  baseRef?: string;
  notes?: string;
  muted?: boolean;
  parent?: string;
  imported?: boolean;
  created?: boolean;
};
export type WorktreeDetails = Record<string, WorktreeDetail>;
export function worktreeDetails(raw: unknown): WorktreeDetails {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const data: WorktreeDetails = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!id || !value || typeof value !== 'object' || Object.hasOwn(Object.prototype, id)) continue;
    const saved = value as Partial<WorktreeDetail>;
    const detail: WorktreeDetail = {};
    if (saved.muted === true) detail.muted = true;
    if (saved.imported === true) detail.imported = true;
    if (saved.created === true) detail.created = true;
    if (typeof saved.baseRef === 'string' && /^refs\/(heads|remotes)\//.test(saved.baseRef)) detail.baseRef = saved.baseRef;
    if (typeof saved.notes === 'string' && saved.notes.trim()) detail.notes = saved.notes;
    if (typeof saved.parent === 'string' && saved.parent !== id && saved.parent && !Object.hasOwn(Object.prototype, saved.parent))
      detail.parent = saved.parent;
    if (Object.keys(detail).length) data[id] = detail;
  }
  return data;
}

// Parent links are UI metadata. A reparent never checks out a branch or
// changes Git history. Ignore cycles (including malformed persisted links).
export function canParent(details: WorktreeDetails, child: string, parent: string) {
  if (!child || !parent || details[child]?.parent === parent) return false;
  const seen = new Set([child]);
  let next: string | undefined = parent;
  while (next) {
    if (seen.has(next)) return false;
    seen.add(next);
    next = details[next]?.parent;
  }
  return true;
}
export function setParent(details: WorktreeDetails, ids: string[], parent?: string): WorktreeDetails {
  if (parent && ids.some((id) => !canParent(details, id, parent))) return details;
  const next = { ...details };
  for (const id of ids) {
    const row = { ...next[id] };
    if (parent) row.parent = parent;
    else delete row.parent;
    if (Object.keys(row).length) next[id] = row;
    else delete next[id];
  }
  return next;
}
export function descendants(details: WorktreeDetails, id: string, available: Set<string>) {
  const children = new Map<string, string[]>();
  for (const child of available) {
    const parent = details[child]?.parent;
    if (parent) {
      const rows = children.get(parent) ?? [];
      rows.push(child);
      children.set(parent, rows);
    }
  }
  const queue = [id],
    seen = new Set(queue);
  for (const next of queue) {
    for (const child of children.get(next) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return queue.slice(1);
}
export type NestedEntry = SidebarEntry & { depth: number; childCount: number };
export type NestedSection = Omit<SidebarSection, 'entries'> & { entries: NestedEntry[] };
export function nestedSections(sections: SidebarSection[], details: WorktreeDetails, folded: Set<string>): NestedSection[] {
  const visible = new Map(sections.flatMap((section) => section.entries.map((e) => [e.row.id, e] as const)));
  const children = new Map<string, SidebarEntry[]>();
  const nested = new Set<string>();
  for (const [id, entry] of visible) {
    const parent = details[id]?.parent;
    if (!parent || !visible.has(parent) || entry.pinned || !entry.row.tree) continue;
    const seen = new Set([id]);
    let current: string | undefined = parent;
    while (current && visible.has(current) && !seen.has(current)) {
      seen.add(current);
      current = details[current]?.parent;
    }
    if (current && seen.has(current)) continue;
    const rows = children.get(parent) ?? [];
    rows.push(entry);
    children.set(parent, rows);
    nested.add(id);
  }
  return sections
    .map((section) => {
      const entries: NestedEntry[] = [];
      const stack = section.entries
        .filter((e) => !nested.has(e.row.id))
        .reverse()
        .map((entry) => ({ entry, depth: 0 }));
      while (stack.length) {
        const item = stack.pop()!;
        const { entry, depth } = item;
        const list = children.get(entry.row.id) ?? [];
        entries.push({ ...entry, depth, childCount: list.length });
        if (!folded.has(entry.row.id)) for (const child of list.slice().reverse()) stack.push({ entry: child, depth: depth + 1 });
      }
      return { ...section, entries };
    })
    .filter((s) => s.entries.length > 0);
}
export type WorktreeVisibility = { roots: string[]; enabled: Record<string, boolean> };
export function normalizeSourceRoot(value: string) {
  if (!value.trim()) return '';
  const path = sourcePath(value.trim());
  if (!path || path.length > 4096 || path.includes('\0') || !/^(?:[a-zA-Z]:)?\//.test(path)) return '';
  if (path.split('/').some((part) => part === '..' || part === '.')) return '';
  return path;
}
export function visibilityOptions(raw: unknown): WorktreeVisibility {
  const data = raw && typeof raw === 'object' ? (raw as Partial<WorktreeVisibility>) : {};
  const roots = Array.isArray(data.roots)
    ? [
        ...new Set(
          data.roots
            .filter((item) => typeof item === 'string')
            .map(normalizeSourceRoot)
            .filter(Boolean),
        ),
      ].slice(0, 32)
    : [];
  const enabled: Record<string, boolean> = {};
  for (const key of [
    'claude',
    'gsd',
    'other',
    ...roots,
    ...Object.keys(data.enabled ?? {})
      .filter((key) => normalizeSourceRoot(key) === key)
      .slice(0, 64),
  ]) {
    if (typeof data.enabled?.[key] === 'boolean') enabled[key] = data.enabled[key];
  }
  return { roots, enabled };
}
export const globalVisibilityKey = 'work:worktree-visibility:v1';
// Git reports absolute paths. Only Windows paths fold case and separators.
function sourcePath(value: string) {
  const windows = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(value);
  const path = value.normalize('NFC');
  const normalized = (windows ? path.replaceAll('\\', '/') : path).replace(/(?!^)\/{2,}/g, '/');
  const root = normalized.replace(/\/+$/, '') || '/';
  if (!windows) return root;
  const wsl = root.match(/^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)(\/.*)?$/i);
  if (wsl) return '//wsl.localhost/' + wsl[1]!.toLowerCase() + (wsl[2] ?? '');
  return /^[a-z]:$/i.test(root) ? root.toLowerCase() + '/' : root.toLowerCase();
}

// A scratch workspace can live under any checkout of the same repository.
// A similarly named directory under a different repository must stay "other".
export function worktreeSources(
  cards: readonly BoardCard[],
  meta: Record<string, { visibility?: WorktreeVisibility | undefined }>,
  global: WorktreeVisibility,
) {
  const checkouts = new Map<string, Set<string>>();
  for (const card of cards) {
    const repo = card.repository.path;
    const paths = checkouts.get(repo) ?? new Set([sourcePath(repo)]);
    paths.add(sourcePath(card.path));
    checkouts.set(repo, paths);
  }
  const sources = new Map<string, string>();
  for (const card of cards) {
    const repo = card.repository.path;
    const path = sourcePath(card.path);
    let key: string | undefined;
    for (const [id, marker] of [
      ['claude', '/.claude/worktrees/'],
      ['gsd', '/.gsd-workspaces/'],
    ] as const) {
      for (let index = path.indexOf(marker); index !== -1; index = path.indexOf(marker, index + 1)) {
        const prefix = path.slice(0, index) || '/';
        if (checkouts.get(repo)?.has(/^[a-z]:$/i.test(prefix) ? prefix + '/' : prefix)) {
          key = id;
          break;
        }
      }
      if (key) break;
    }
    const match = (root: string) => path !== root && path.startsWith(root.endsWith('/') ? root : root + '/');
    sources.set(card.id, key ?? meta[repo]?.visibility?.roots.find(match) ?? global.roots.find(match) ?? 'other');
  }
  return sources;
}
export function isExternal(tree: BoardCard, detail: WorktreeDetail | undefined) {
  return !tree.primary && !tree.registeredPath && !detail?.imported && !detail?.created;
}
export function sourceVisible(key: string, options: WorktreeVisibility, global: WorktreeVisibility) {
  return options.enabled[key] ?? global.enabled[key] ?? false;
}
export function visibleTree(
  tree: BoardCard,
  detail: WorktreeDetail | undefined,
  options: WorktreeVisibility,
  global: WorktreeVisibility,
  source: string,
) {
  return !isExternal(tree, detail) || sourceVisible(source, options, global);
}

export function allowsWorkspaceNotification(
  path: string,
  card: BoardCard | undefined,
  details: WorktreeDetails,
  meta: Record<string, { hidden?: boolean | undefined }>,
  visible: readonly BoardCard[],
) {
  if (!path || details[card?.id ?? path]?.muted || meta[card?.repository.path ?? path]?.hidden) return false;
  return !card || visible.some((item) => item.id === card.id);
}
