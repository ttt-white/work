import type { ResourceMetrics } from '@/mygo';
import type { ResourceRow, ResourceSort } from './resource-inventory.ts';

export {
  projectResources,
  toggleResourceKey,
  type ResourceBinding,
  type ResourceRow,
  type ResourceSort,
} from './resource-inventory.ts';

export type ResourceGroup = {
  id: string;
  title: string;
  workspace: string;
  metrics: ResourceMetrics | null;
  rows: ResourceRow[];
};
export function formatMemory(bytes: number, capacity = false) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const mb = Math.round(bytes / 1048576);
  if (mb < 1024) return `${mb} MB`;
  const gb = bytes / 1073741824;
  return `${capacity ? Number(gb.toFixed(1)) : gb < 99.95 ? gb.toFixed(1) : Math.round(gb)} GB`;
}
export function formatCpu(value: number) {
  if (!Number.isFinite(value)) return '—';
  return value <= 0 ? '0%' : value < 0.5 ? '<1%' : `${Math.round(value)}%`;
}
export function sumResources(rows: readonly { metrics: ResourceMetrics | null }[]) {
  let result: ResourceMetrics | null = null;
  for (const { metrics } of rows) {
    if (!metrics) continue;
    result ??= { cpu: 0, memory: 0 };
    result.cpu += metrics.cpu;
    result.memory += metrics.memory;
  }
  return result;
}
export function sortResources<T extends { id: string; title: string; metrics: ResourceMetrics | null }>(
  rows: T[],
  sort: ResourceSort,
) {
  return [...rows].sort((a, b) => {
    const order = sort === 'name' ? a.title.localeCompare(b.title) : (b.metrics?.[sort] ?? -1) - (a.metrics?.[sort] ?? -1);
    return order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}
export function groupResources(rows: ResourceRow[], sort: ResourceSort, pty = false) {
  const grouped = new Map<string, ResourceGroup>();
  for (const row of rows) {
    const workspace = row.workspace;
    const title =
      pty && !row.binding && !row.otherWindow
        ? '不在标签页中'
        : row.binding?.branch || workspace.split(/[\\/]/).filter(Boolean).at(-1) || '未分配';
    const id = pty && !row.binding && !row.otherWindow ? 'unbound' : JSON.stringify([workspace, title, row.otherWindow]);
    const group = grouped.get(id) ?? {
      id,
      title: row.otherWindow ? `${title} · 其他窗口` : title,
      workspace,
      rows: [],
      metrics: null,
    };
    group.rows.push(row);
    grouped.set(id, group);
  }
  const titles = new Set<string>();
  const duplicates = new Set<string>();
  for (const group of grouped.values()) {
    if (titles.has(group.title)) duplicates.add(group.title);
    titles.add(group.title);
  }
  const groups = [...grouped.values()].map((group) => {
    const repo = group.workspace.split(/[\\/]/).filter(Boolean).at(-1);
    const title = pty && duplicates.has(group.title) && repo ? `${repo} / ${group.title}` : group.title;
    return { ...group, title, metrics: sumResources(group.rows), rows: sortResources(group.rows, sort) };
  });
  return sortResources(groups, sort);
}
// Group linked checkouts under their repository without merging distinct branches or windows.
export function resourceProjects(
  groups: ResourceGroup[],
  sort: ResourceSort,
  projectFor: (workspace: string) => { path: string; name: string },
) {
  const repos = new Map<string, { id: string; title: string; groups: ResourceGroup[] }>();
  for (const group of groups) {
    const project = projectFor(group.workspace);
    const id = `repo:${project.path}`;
    const repo = repos.get(id) ?? { id, title: project.name, groups: [] };
    repo.groups.push(group);
    repos.set(id, repo);
  }
  return sortResources(
    [...repos.values()].map((repo) => ({ ...repo, metrics: sumResources(repo.groups) })),
    sort,
  );
}
