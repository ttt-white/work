import type { ExplorerRow } from './workspace-files';

export type ExplorerSelection = { active: string; anchor: string; paths: Set<string> };

export function singleSelection(path = ''): ExplorerSelection {
  return { active: path, anchor: path, paths: new Set(path ? [path] : []) };
}

export function selectExplorerPath(current: ExplorerSelection, order: ReadonlyMap<string, ExplorerRow>, path: string, shift: boolean, toggle: boolean): ExplorerSelection {
  if (!shift && !toggle) return singleSelection(path);
  const paths = toggle ? new Set(current.paths) : new Set<string>();
  if (!shift) {
    if (paths.has(path)) paths.delete(path);
    else paths.add(path);
    const active = paths.has(path) ? path : [...order.keys()].find(candidate => paths.has(candidate)) ?? '';
    return { active, anchor: active, paths };
  }
  const anchor = order.has(current.anchor) ? current.anchor : path;
  const all = [...order.keys()];
  const a = all.indexOf(anchor), b = all.indexOf(path);
  if (a < 0 || b < 0) return singleSelection(path);
  for (let i = Math.min(a,b); i <= Math.max(a,b); i++) paths.add(all[i]!);
  return { active: path, anchor, paths };
}

export type TreeNavigation = { path: string; expanded?: boolean };
export function navigateExplorer(rows: readonly ExplorerRow[], index: number, path: string, key: string, shift: boolean): TreeNavigation | undefined {
  const last = rows.length - 1;
  if (last < 0) return;
  const step = Math.max(1, Math.floor(rows.length / 10));
  const target = (i: number) => ({path: rows[Math.min(last,Math.max(0,i))]!.path});
  switch (key) {
    case 'ArrowUp': return target(index < 0 ? last : index - 1);
    case 'ArrowDown': return target(index < 0 ? 0 : index + 1);
    case 'PageUp': return target(index < 0 ? last : index - step);
    case 'PageDown': return target(index < 0 ? 0 : index + step);
    case 'Home': return target(0);
    case 'End': return target(last);
    case 'ArrowLeft': case 'ArrowRight': break;
    default: return;
  }
  const row = rows[index];
  if (!row) return;
  const right = key === 'ArrowRight';
  if (!shift && row.segments) {
    const i = row.segments.findIndex(part => part.path === path);
    const adjacent = row.segments[i + (right ? 1 : -1)];
    if (i >= 0 && adjacent) return {path: adjacent.path};
  }
  if (row.directory && row.open !== right) return {path: row.path, expanded: right};
  if (right) return target(row.open && rows[index+1]?.parent === row.path ? index + 1 : index);
  return row.depth && row.parent ? { path: row.parent } : undefined;
}

export function updateSelectionPaths(current: ExplorerSelection, map: (path: string) => string) {
  const paths = new Set<string>();
  let changed = false;
  for (const path of current.paths) {
    const next = map(path);
    if (next !== path) changed = true;
    if (next) paths.add(next);
  }
  if (!changed) return current;
  const first = paths.values().next().value ?? '';
  const active = map(current.active) || first;
  return {paths, active, anchor: map(current.anchor) || active};
}
