import type { FileChange, WorkspaceFileAction, WorkspaceFileEntry, WorkspaceFileResult, WorkspaceFileScope } from '@/mygo';

export function fileScopeOf({ path, branch, detached }: WorkspaceFileScope): WorkspaceFileScope {
  return { path, branch, detached };
}
export function inFolder(path: string, folder: string) {
  return !folder || path === folder || path.startsWith(folder + '/');
}
export function fileName(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}
export function fileParent(path: string) {
  return path.substring(0, path.lastIndexOf('/'));
}
export function joinFile(dir: string, name: string) {
  return dir ? `${dir}/${name}` : name;
}
export function folderChain(path: string) {
  const parts = path.split('/');
  parts.pop();
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}
export function renamePath(path: string, from: string, to: string) {
  return inFolder(path, from) ? to + path.slice(from.length) : path;
}
export function isMarkdown(path: string) {
  return /\.(md|markdown|mdx)$/i.test(path);
}
export function structuredView(path: string) {
  if (/\.(csv|tsv)$/i.test(path)) return 'table';
  if (/\.ipynb$/i.test(path)) return 'notebook';
  if (/\.svg$/i.test(path)) return 'svg';
  if (/\.(mmd|mermaid)$/i.test(path)) return 'diagram';
  return null;
}
export function markdownTemplateName(path: string) {
  const stem = fileName(path)
    .replace(/\.(md|markdown|mdx)$/i, '')
    .replace(/[\s_-]+/g, ' ')
    .trim();
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : 'Untitled';
}
export function fileNameError(name: string) {
  if (!name.trim() || name === '.' || name === '..' || /[\\/\0\r\n]/.test(name)) return '请输入有效的名称';
  if (name.toLowerCase() === '.git') return '不能操作 Git 内部文件';
  if (new TextEncoder().encode(name).length > 255) return '文件名过长';
  return '';
}

export type ExplorerOptions = { dotfiles: boolean; ignored: boolean; compact: boolean };
export type DirectoryMap = ReadonlyMap<string, readonly WorkspaceFileEntry[]>;
export type ExplorerRow = WorkspaceFileEntry & {
  depth: number;
  label: string;
  open: boolean;
  parent: string;
  segments?: ExplorerRow[];
};
const collator = new Intl.Collator('en', { numeric: true });
function compareEntries(a: WorkspaceFileEntry, b: WorkspaceFileEntry) {
  return (
    Number(b.directory) - Number(a.directory) ||
    collator.compare(fileName(a.path), fileName(b.path)) ||
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  );
}
function insertEntries(ordered: WorkspaceFileEntry[], incoming: Iterable<WorkspaceFileEntry>) {
  for (const entry of incoming) {
    let low = 0;
    let high = ordered.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (compareEntries(ordered[mid]!, entry) < 0) low = mid + 1;
      else high = mid;
    }
    ordered.splice(low, 0, entry);
  }
  return ordered;
}

export function mergeDirectoryEntries(
  previous: readonly WorkspaceFileEntry[],
  changed: ReadonlySet<string>,
  incoming: WorkspaceFileEntry[],
) {
  const kept = previous.filter((row) => !changed.has(row.path));
  // A link that was activated in place may be out of order among the files.
  if (kept.some((row) => row.symlink && row.directory)) return kept.concat(incoming).sort(compareEntries);
  return insertEntries(kept, incoming);
}

export function sortEntries(entries: WorkspaceFileEntry[], previous?: readonly WorkspaceFileEntry[]) {
  // Readdir order is unspecified. Retain the existing display order on refresh
  // and insert small deltas without running the numeric collator on every name.
  // Activated symlinks can change kind in place, so their order needs rebuilding.
  if (!previous || entries.length < 128 || previous.some((row) => row.symlink && row.directory))
    return entries.sort(compareEntries);
  const remaining = new Map<string, WorkspaceFileEntry>();
  for (const entry of entries) remaining.set(entry.path, entry);
  const ordered: WorkspaceFileEntry[] = [];
  for (const old of previous) {
    const entry = remaining.get(old.path);
    if (entry?.directory !== old.directory) continue;
    ordered.push(entry);
    remaining.delete(old.path);
  }
  return remaining.size > 16 ? entries.sort(compareEntries) : insertEntries(ordered, remaining.values());
}

// A directory mtime also changes when a child changes. Use its stable file id
// where available and reserve the full version comparison for symlinks.
export function explorerListingChanges(before: readonly WorkspaceFileEntry[], after: readonly WorkspaceFileEntry[]) {
  const next = new Map<string, WorkspaceFileEntry>();
  for (const row of after) next.set(row.path, row);
  const removed = new Set<string>(),
    invalidated = new Set<string>();
  for (const old of before) {
    const row = next.get(old.path);
    if (!row || old.directory !== row.directory) removed.add(old.path);
    if (
      old.directory &&
      (!row?.directory ||
        !!old.linked !== !!row.linked ||
        old.symlink !== row.symlink ||
        (old.symlink ? row.version !== old.version : row.identity !== old.identity))
    )
      invalidated.add(old.path);
  }
  // A replacement can keep its own expansion, but never a previous tree's children.
  const stale = (path: string) => removed.has(path) || folderChain(path).some((dir) => invalidated.has(dir));
  return { removed, invalidated, stale };
}

// A staged removal may already have been recreated by an unstaged change.
export function hasWorktreeFile(path: string, changes: readonly Pick<FileChange, 'path' | 'oldPath' | 'status' | 'staged'>[]) {
  let missing = false;
  for (const change of changes) {
    if (change.path === path) {
      if (change.status === 'deleted') missing = true;
      else if (!change.staged) return true;
    } else if (change.status === 'renamed' && change.oldPath === path) missing = true;
  }
  return !missing;
}

export function createNameError(name: string) {
  for (const segment of name.split('/')) {
    const error = fileNameError(segment);
    if (error) return error;
  }
  return '';
}

export function folderIncludePattern(path: string) {
  return path ? path.replace(/[\\*?[\]{}!,]/g, '\\$&').replace(/^\s/, '\\$&') + '/**' : '';
}

// A compact row is still several actionable paths. Only its last directory controls the chevron.
export function explorerRows(
  dirs: DirectoryMap,
  expanded: ReadonlySet<string>,
  options: ExplorerOptions,
  root = '',
  editingPath = '',
  errors?: ReadonlyMap<string, string>,
) {
  const rows: ExplorerRow[] = [];
  const visible = (entry: WorkspaceFileEntry) =>
    (options.dotfiles || !fileName(entry.path).startsWith('.')) &&
    (options.ignored || (!entry.ignored && fileName(entry.path) !== 'node_modules'));
  function project(entry: WorkspaceFileEntry, depth: number, ignored: boolean): ExplorerRow {
    return {
      ...entry,
      ignored: ignored || entry.ignored,
      depth,
      label: fileName(entry.path),
      parent: fileParent(entry.path),
      open: entry.directory && expanded.has(entry.path),
    };
  }
  function visit(parent: string, depth: number, ignored: boolean) {
    for (const entry of dirs.get(parent) ?? []) {
      if (!visible(entry)) continue;
      let row = project(entry, depth, ignored);
      let segments: ExplorerRow[] | undefined;
      let length = row.label.length;
      while (
        options.compact &&
        row.open &&
        !row.symlink &&
        row.path !== editingPath &&
        !errors?.has(row.path) &&
        (segments?.length ?? 1) < 3
      ) {
        const children = dirs.get(row.path);
        const child = children?.[0];
        if (
          children?.length !== 1 ||
          !child?.directory ||
          child.symlink ||
          child.path === editingPath ||
          fileParent(child.path) !== row.path ||
          !visible(child)
        )
          break;
        length += fileName(child.path).length;
        if (length > 18) break;
        segments ??= [row];
        row = project(child, depth, row.ignored);
        segments.push(row);
      }
      rows.push(segments ? { ...row, segments, label: segments.map((part) => part.label).join('/'), parent } : row);
      if (row.open) visit(row.path, depth + 1, row.ignored);
    }
  }
  visit(root, 0, false);
  return rows;
}

export function explorerIndex(rows: readonly ExplorerRow[]) {
  const byPath = new Map<string, ExplorerRow>();
  const indexes = new Map<string, number>();
  rows.forEach((row, index) => {
    for (const part of row.segments ?? [row]) {
      byPath.set(part.path, part);
      indexes.set(part.path, index);
    }
  });
  return { byPath, indexes };
}

const priority: Record<string, number> = { conflict: 6, deleted: 5, modified: 4, added: 3, untracked: 3, renamed: 2, copied: 1 };
export function explorerStatuses(changes: readonly { path: string; status: string; conflict?: string }[]) {
  const result = new Map<string, string>();
  function add(path: string, status: string) {
    const old = result.get(path);
    if (!old || (priority[status] ?? 0) > (priority[old] ?? 0)) result.set(path, status);
  }
  for (const change of changes) {
    const status = change.conflict ? 'conflict' : change.status;
    add(change.path, status);
    if (status !== 'deleted') for (const parent of folderChain(change.path)) add(parent, status);
  }
  return result;
}

export function immediateEntries(files: readonly string[], dir: string) {
  const entries = new Map<string, WorkspaceFileEntry>();
  for (const file of files) {
    if (!inFolder(file, dir) || file === dir) continue;
    const name = file.slice(dir ? dir.length + 1 : 0).split('/')[0];
    if (!name || name.toLowerCase() === '.git') continue;
    const path = joinFile(dir, name);
    entries.set(path, { path, directory: file !== path, symlink: false, ignored: false, version: '' });
  }
  return sortEntries([...entries.values()]);
}
// Copy preserves the full selection. Editing or moving a parent already covers its descendants.
export function topLevelEntries(entries: readonly ExplorerRow[]) {
  const parents = new Set(entries.filter((row) => row.directory).map((row) => row.path));
  return entries.filter((row) => !folderChain(row.path).some((dir) => parents.has(dir)));
}
export function selectedEntries(rows: readonly ExplorerRow[], selected: ReadonlySet<string>) {
  const result: ExplorerRow[] = [];
  for (const row of rows) for (const part of row.segments ?? [row]) if (selected.has(part.path)) result.push(part);
  return topLevelEntries(result);
}
export function inverseFileAction(action: WorkspaceFileAction, result: WorkspaceFileResult): WorkspaceFileAction | undefined {
  switch (action.kind) {
    case 'move':
      return { kind: 'move', path: result.path, target: action.path, version: result.version };
    case 'create-file':
    case 'create-folder':
      return { kind: 'trash', path: result.path, version: result.version, undoCreate: true };
    case 'restore':
      return { kind: 'trash', path: result.path, version: result.version };
    case 'trash':
      return result.restoreId ? { kind: 'restore', path: result.path, version: result.restoreId } : undefined;
    default:
      return undefined;
  }
}
