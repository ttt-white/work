import type { FileChange, WorkspaceCommit } from '../../mygo.ts';

export type CommitView = {
  kind: 'commit';
  hash: string;
  parent?: string;
  path?: string;
  oldPath?: string;
  subject?: string;
  message?: string;
  entries?: FileChange[];
};

export function commitView(item: Pick<WorkspaceCommit, 'hash' | 'subject' | 'message'> & Partial<Pick<WorkspaceCommit, 'parents'>>, entries?: FileChange[]): CommitView {
  return { kind: 'commit', hash: item.hash, ...(item.parents ? {parent:item.parents[0]??''}:{}), subject: item.subject, message: item.message, ...(entries ? { entries } : {}) };
}

export function commitMessageBody(subject = '', message = '') {
  const text = message.trim().replace(/\r\n?/g, '\n');
  const first = text.split('\n', 1)[0] ?? '';
  return subject && first.trim() === subject.trim() ? text.slice(first.length).trim() : text;
}

export type CompareView = Omit<CommitView, 'kind'> & {
  kind: 'compare';
  left: string;
  base: string;
  common: boolean;
  mergeBase: string;
};
export type FileHistoryView = { kind: 'file-history'; hash: string; path: string; directory: boolean };

export function historicalFile(view: CommitView | CompareView, entry: FileChange): CommitView | CompareView {
  const file = { hash: view.hash, path: entry.path, ...(entry.oldPath ? { oldPath: entry.oldPath } : {}) };
  if (view.kind === 'compare') return { ...file, kind: 'compare', left: view.left, base: view.base, common: view.common, mergeBase: view.mergeBase };
  return { ...file, kind: 'commit', ...(view.parent!==undefined?{parent:view.parent}:{}) };
}

export type GitView =
  | { kind: 'file'; path: string; staged: boolean }
  | { kind: 'changes'; staged?: boolean; conflicts?: boolean }
  | { kind: 'branch'; base: string; path?: string; oldPath?: string }
  | CommitView
  | CompareView
  | FileHistoryView
  | { kind: 'graph' };

export function refLabel(base: string) {
  return base.replace(/^refs\/(heads|remotes)\//, '');
}

export function gitViewTitle(view: GitView): string {
  switch (view.kind) {
    case 'file':
      return `${view.path.split('/').at(-1)} · ${view.staged ? '已暂存' : '更改'}`;
    case 'changes':
      return view.conflicts ? '冲突' : view.staged === undefined ? '所有更改' : view.staged ? '已暂存的更改' : '未暂存的更改';
    case 'branch':
      return view.path?.split('/').at(-1) || `分支差异 · ${refLabel(view.base)}`;
    case 'commit':
      return view.path?.split('/').at(-1) || `提交 · ${view.hash.slice(0, 7)}${view.subject ? ' · ' + view.subject : ''}`;
    case 'compare':
      return (view.path ? view.path.split('/').at(-1) + ' · ' : '比较 · ') + view.base.slice(0, 8) + ' → ' + view.hash.slice(0, 8);
    case 'file-history':
      return (view.directory ? '目录历史 · ' : '文件历史 · ') + view.path.split('/').at(-1);
    case 'graph':
      return 'Git 图';
  }
}

export function gitViewKey(view: GitView) {
  switch (view.kind) {
    case 'file':
      return `${view.staged ? 'index' : 'work'}:${view.path}`;
    case 'changes':
      return `changes:${view.conflicts ? 'conflicts' : view.staged}`;
    case 'branch':
      return `branch:${view.base}:${view.path ?? ''}`;
    case 'commit':
      return `commit:${view.hash}:${view.path ?? ''}`;
    case 'compare':
      return ['compare', view.left, view.base, view.hash, view.common, view.path ?? ''].join(':');
    case 'file-history':
      return ['history', view.hash, view.directory, view.path].join(':');
    case 'graph':
      return 'graph';
  }
}
export function fileChangeKey(change: Pick<FileChange, 'path' | 'staged'>) {
  return gitViewKey({ kind: 'file', path: change.path, staged: change.staged });
}

export type PatchSection = { path: string; oldPath: string; deleted: boolean; raw: string; added: number; removed: number };
export type PatchLine = { kind: 'context' | 'add' | 'remove' | 'header' | 'info'; text: string; before?: number; after?: number };
export type PatchRow = { left?: PatchLine; right?: PatchLine; full?: PatchLine };

// Git quotes control characters even with core.quotePath=false. Only use parsed paths for display and file navigation.
function decodePath(path: string) {
  if (!path.startsWith('"')) return path;
  try {
    return String(JSON.parse(path));
  } catch {
    return path.slice(1, -1);
  }
}
function fileHeader(line: string) {
  const name = decodePath(line.slice(4).replace(/\t$/, ''));
  return name === '/dev/null' ? '' : name.replace(/^[ab]\//, '');
}
export function splitGitPatch(patch: string, fallback = ''): PatchSection[] {
  const sections: PatchSection[] = [];
  for (const raw of patch.split(/(?=^diff --git )/m)) {
    if (!raw || (!raw.startsWith('diff --git ') && !raw.includes('@@ '))) continue;
    let path = '',
      oldPath = '',
      deleted = false,
      added = 0,
      removed = 0,
      hunk = false;
    for (const line of raw.split('\n')) {
      if (line.startsWith('@@ ')) {
        hunk = true;
        continue;
      }
      if (hunk) {
        if (line.startsWith('+')) added++;
        else if (line.startsWith('-')) removed++;
        continue;
      }
      if (line.startsWith('--- ')) oldPath = fileHeader(line);
      else if (line.startsWith('+++ ')) {
        path = fileHeader(line);
        deleted = !path;
      } else if (line.startsWith('rename from ')) oldPath = decodePath(line.slice(12));
      else if (line.startsWith('rename to ')) path = decodePath(line.slice(10));
      else if (line.startsWith('deleted file mode ')) deleted = true;
    }
    if (!path && !oldPath) {
      const file = raw.split('\n', 1)[0] ?? '';
      const pair = /^diff --git a\/(.+) b\/\1$/.exec(file);
      path = fallback || pair?.[1] || file.replace(/^diff --git /, '');
    }
    sections.push({ raw, path: path || oldPath, oldPath, added, removed, deleted });
  }
  return sections;
}

export function patchRows(raw: string, split: boolean): PatchRow[] {
  const rows: PatchRow[] = [];
  const left: PatchLine[] = [],
    right: PatchLine[] = [];
  let before = 0,
    after = 0,
    hunk = false;
  function flush() {
    const count = Math.max(left.length, right.length);
    for (let i = 0; i < count; i++) {
      const row: PatchRow = {};
      const a = left[i],
        b = right[i];
      if (a) row.left = a;
      if (b) row.right = b;
      rows.push(row);
    }
    left.length = right.length = 0;
  }
  for (const text of raw.split('\n')) {
    if (!text) continue;
    const marker = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (marker) {
      flush();
      hunk = true;
      before = Number(marker[1]);
      after = Number(marker[2]);
      rows.push({ full: { kind: 'header', text } });
      continue;
    }
    if (!hunk && /^(diff --git |index |--- |\+\+\+ )/.test(text)) continue;
    let line: PatchLine;
    if (hunk && text.startsWith('+')) line = { kind: 'add', text: text.slice(1), after: after++ };
    else if (hunk && text.startsWith('-')) line = { kind: 'remove', text: text.slice(1), before: before++ };
    else if (hunk && text.startsWith(' ')) line = { kind: 'context', text: text.slice(1), before: before++, after: after++ };
    else line = { kind: 'info', text };
    if (!split) rows.push({ full: line });
    else if (line.kind === 'add') right.push(line);
    else if (line.kind === 'remove') left.push(line);
    else {
      flush();
      rows.push(line.kind === 'context' ? { left: line, right: line } : { full: line });
    }
  }
  flush();
  return rows;
}

export type ChangeArea = 'conflicts' | 'staged' | 'changes';
export type ChangeTreeRow =
  | { kind: 'directory'; key: string; name: string; depth: number; collapsed: boolean; items: FileChange[] }
  | { kind: 'file'; key: string; change: FileChange; depth: number };
const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function groupChanges(changes: FileChange[], filter: string, stagedFirst: boolean) {
  const query = filter.trim().toLowerCase().normalize('NFC');
  const groups: Record<ChangeArea, FileChange[]> = { conflicts: [], changes: [], staged: [] };
  for (const change of changes) {
    if (query && !change.path.toLowerCase().normalize('NFC').includes(query)) continue;
    groups[change.status === 'conflicted' ? 'conflicts' : change.staged ? 'staged' : 'changes'].push(change);
  }
  const order: ChangeArea[] = stagedFirst ? ['conflicts', 'staged', 'changes'] : ['conflicts', 'changes', 'staged'];
  return order
    .filter((area) => groups[area].length)
    .map((area) => ({
      area,
      items: groups[area].sort((a, b) => compare.compare(a.path, b.path) || a.path.localeCompare(b.path)),
    }));
}
export function changeRows(
  area: ChangeArea | 'committed' | 'commit',
  changes: FileChange[],
  tree: boolean,
  collapsed: ReadonlySet<string>,
): ChangeTreeRow[] {
  const result: ChangeTreeRow[] = [];
  function walk(items: FileChange[], depth: number, prefix: string) {
    const files: FileChange[] = [],
      dirs = new Map<string, FileChange[]>();
    for (const item of items) {
      const slash = tree ? item.path.indexOf('/', prefix.length) : -1;
      if (slash < 0) {
        files.push(item);
        continue;
      }
      const dir = item.path.slice(prefix.length, slash);
      const rows = dirs.get(dir) ?? [];
      rows.push(item);
      dirs.set(dir, rows);
    }
    for (const [name, rows] of dirs) {
      const path = prefix + name + '/';
      const key = area + ':' + path;
      result.push({ kind: 'directory', key, depth, name, items: rows, collapsed: collapsed.has(key) });
      if (!collapsed.has(key)) walk(rows, depth + 1, path);
    }
    for (const change of files) result.push({ kind: 'file', key: fileChangeKey(change), change, depth });
  }
  walk(changes, 0, '');
  return result;
}
export function selectedChangeRange(rows: string[], anchor: string, key: string): string[] {
  const start = rows.indexOf(anchor),
    end = rows.indexOf(key);
  return start < 0 || end < 0 ? [] : rows.slice(Math.min(start, end), Math.max(start, end) + 1);
}
