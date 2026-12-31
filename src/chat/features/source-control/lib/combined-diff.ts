import type { FileChange } from '../../../../mygo.ts';

export function diffTreeWidth(stored: unknown, available = 0) {
  const narrow = available > 0 && available < 400;
  const min = narrow ? Math.floor(available / 2) : 200;
  const max = narrow ? min : available > 0 ? Math.min(640, available - 200) : 640;
  const requested = typeof stored === 'number' && Number.isFinite(stored) ? stored : 256;
  return { width: Math.min(max, Math.max(min, requested)), min, max };
}

export function diffExtension(path: string) {
  const file = path.slice(path.lastIndexOf('/') + 1);
  const dot = file.lastIndexOf('.');
  return dot > 0 && dot < file.length - 1 ? file.slice(dot).toLowerCase() : '';
}

export type DiffTreeRow =
  | { kind: 'folder'; key: string; name: string; depth: number; count: number; closed: boolean }
  | { kind: 'file'; key: string; entry: FileChange; depth: number };

// Keep the original Git entry on each leaf. A filtered row index is never a
// valid index in the full diff, especially for renames and nested folders.
export function diffTreeRows(
  entries: FileChange[],
  query: string,
  excluded: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
  collapsed: ReadonlySet<string>,
  flat = false,
) {
  const rows: DiffTreeRow[] = [];
  if (query.length > 2048 || new TextEncoder().encode(query).length > 2048) return rows;
  const needle = query.trim().normalize('NFC').toLowerCase();
  type Folder = { children: Map<string, Folder>; files: FileChange[]; count: number };
  const folder = (): Folder => ({ children: new Map(), files: [], count: 0 });
  const root = folder();
  for (const entry of entries) {
    if (hidden.has(entry.path) || excluded.has(diffExtension(entry.path))) continue;
    if (needle && ![entry.path, entry.oldPath, entry.status].join(' ').normalize('NFC').toLowerCase().includes(needle)) continue;
    if (flat) {rows.push({kind:'file',key:entry.path,depth:0,entry});continue}
    const parts = entry.path.split('/');
    parts.pop();
    let current = root;
    for (const part of parts) {
      const child = current.children.get(part) ?? folder();
      current.children.set(part, child);
      child.count++;
      current = child;
    }
    current.files.push(entry);
  }
  const sort = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  function append(node: Folder, depth: number, prefix: string) {
    for (const [dir, child] of [...node.children].sort(([a], [b]) => sort.compare(a, b))) {
      let name = dir,
        nested = child;
      while (nested.children.size === 1 && !nested.files.length) {
        const [part, next] = nested.children.entries().next().value!;
        name += '/' + part;
        nested = next;
      }
      const key = prefix + name + '/';
      const closed = collapsed.has(key);
      rows.push({ kind: 'folder', key, name, depth, count: nested.count, closed });
      if (!closed) append(nested, depth + 1, key);
    }
    for (const entry of node.files.sort((a, b) => sort.compare(a.path, b.path)))
      rows.push({ kind: 'file', key: entry.path, depth, entry });
  }
  append(root, 0, '');
  return rows;
}

export function toggleMember<T>(values: ReadonlySet<T>, key: T) {
  const next = new Set(values);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function limitDiffText(original: string, modified: string) {
  if (original.length + modified.length > 6_000_000) return true;
  for (const text of [original, modified]) {
    let lines = 1;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10 || (text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) !== 10)) {
        if (++lines > 120_000) return true;
      }
    }
  }
  return false;
}

export function diffSectionEstimate(entry: Pick<FileChange, 'added' | 'removed'>) {
  const changed = entry.added + entry.removed;
  return changed > 10000 ? 160 : Math.min(80, changed + 12) * 19 + 19;
}
