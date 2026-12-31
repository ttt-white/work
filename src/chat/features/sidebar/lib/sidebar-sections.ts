import type { WorkspaceColumn } from '../../../../mygo.ts';
import type { SidebarRow } from './sidebar-projects.ts';
import type { BoardProject } from '../../workspace/lib/workspace-board.ts';

export const groupingLabels = { none: '无', 'workspace-status': '状态', repo: '项目' } as const;
export const sortingLabels = { name: '名称', smart: '智能体活动', recent: '最近', repo: '项目', manual: '手动' } as const;
export type SidebarView = {
  group: keyof typeof groupingLabels;
  sort: keyof typeof sortingLabels;
  projectOrder: 'manual' | 'recent';
  hideProjectName: boolean;
  hideProjectIcon: boolean;
  hideNotes: boolean;
  showModels: boolean;
  hideAgents: boolean;
  hidePorts: boolean;
  hideBranch: boolean;
  hideSleeping: boolean;
  hideDetached: boolean;
  hidePrimary: boolean;
  exceptDefault: boolean;
  projects: string[];
  order: string[];
};

export function sidebarView(raw: unknown): SidebarView {
  const data = raw && typeof raw === 'object' ? (raw as Partial<SidebarView>) : {};
  const strings = (value: unknown) =>
    Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id))].slice(0, 4000) : [];
  return {
    group: typeof data.group === 'string' && Object.hasOwn(groupingLabels, data.group) ? data.group : 'repo',
    sort: typeof data.sort === 'string' && Object.hasOwn(sortingLabels, data.sort) ? data.sort : 'recent',
    projectOrder: data.projectOrder === 'recent' ? 'recent' : 'manual',
    hideProjectName: data.hideProjectName === true,
    hideProjectIcon: data.hideProjectIcon === true,
    hideNotes: data.hideNotes === true,
    showModels: data.showModels === true,
    exceptDefault: data.exceptDefault !== false,
    hideAgents: data.hideAgents === true,
    hidePorts: data.hidePorts === true,
    hideBranch: data.hideBranch !== false,
    hideSleeping: data.hideSleeping === true,
    hideDetached: data.hideDetached === true,
    hidePrimary: data.hidePrimary === true,
    projects: strings(data.projects),
    order: strings(data.order),
  };
}

export type SidebarEntry = {
  row: SidebarRow;
  label: string;
  activity: number;
  working: boolean;
  sleeping: boolean;
  unread: boolean;
  pinned: boolean;
  status?: string | undefined;
  inactive?: boolean;
  failed?: boolean;
};
export type SidebarSection = {
  id: string;
  label: string;
  kind: 'pinned' | 'all' | 'status' | 'project';
  project?: BoardProject;
  column?: WorkspaceColumn;
  entries: SidebarEntry[];
};

export function hasSidebarFilters(view: SidebarView) {
  return !!(view.projects.length || view.hidePrimary || view.hideDetached || view.hideSleeping);
}
export const noSidebarFilters = {
  projects: [],
  hideSleeping: false,
  hideDetached: false,
  hidePrimary: false,
  exceptDefault: true,
};

export function isDefaultBranch(row: SidebarRow) {
  return !!row.tree?.primary && !!(row.tree.branch.trim() || row.tree.detached);
}
export function filterSummary(view: SidebarView, projects: readonly BoardProject[]) {
  const selectedCount = projects.filter((p) => view.projects.includes(p.path)).length;
  return {
    count:
      (selectedCount || Number(view.projects.length > 0)) +
      Number(view.hideDetached) +
      Number(view.hidePrimary) +
      Number(view.hideSleeping) +
      Number(view.hideSleeping && !view.exceptDefault),
    clearProjects: view.projects.length > 0 && (projects.length < 2 || !selectedCount),
  };
}
// Revealing a workspace should preserve every unrelated filter.
export function revealSidebarEntry(view: SidebarView, entry: SidebarEntry) {
  const { row } = entry;
  const next = { ...view };
  if (view.projects.length && !view.projects.includes(row.project.path)) next.projects = [...view.projects, row.project.path];
  if (isDefaultBranch(row)) next.hidePrimary = false;
  if (row.tree?.detached) next.hideDetached = false;
  if ((entry.inactive ?? entry.sleeping) && !(row.tree?.primary && view.exceptDefault)) next.hideSleeping = false;
  return next;
}
const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare;

// Project ordering is independent of card ordering. A pin moves a card to the
// pinned section so keyboard navigation, range selection and drag have one ID.
export function sidebarSections(
  entries: SidebarEntry[],
  columns: WorkspaceColumn[],
  view: SidebarView,
  pinnedOrder: readonly string[] = [],
): SidebarSection[] {
  const pins: SidebarSection = { id: 'pinned', label: '已固定', kind: 'pinned', entries: [] };
  const groups = new Map<string, SidebarSection>();
  const projectFilter = new Set(view.projects);
  const ranks = new Map(view.order.map((id, index) => [id, index]));
  const pinnedRanks = new Map(pinnedOrder.map((id, index) => [id, index]));
  if (view.group === 'workspace-status') {
    for (const column of columns)
      groups.set('status:' + column.id, { id: 'status:' + column.id, kind: 'status', label: column.label, column, entries: [] });
  }
  for (const entry of entries) {
    const { project, tree } = entry.row;
    if (
      (projectFilter.size && !projectFilter.has(project.path)) ||
      (view.hideSleeping && (entry.inactive ?? entry.sleeping) && !(tree?.primary && view.exceptDefault)) ||
      (view.hideDetached && tree?.detached) ||
      (view.hidePrimary && isDefaultBranch(entry.row))
    )
      continue;
    if (entry.pinned) {
      pins.entries.push(entry);
      continue;
    }
    let section: SidebarSection;
    if (view.group === 'repo') {
      section = groups.get(project.path) ?? { kind: 'project', id: project.path, label: project.name, project, entries: [] };
    } else if (view.group === 'workspace-status') {
      const status = tree?.status ?? (columns.some((c) => c.id === entry.status) ? entry.status : columns[0]?.id);
      const id = 'status:' + (status ?? '');
      section = groups.get(id) ?? { kind: 'status', id, label: status || '未设置', entries: [] };
    } else {
      section = groups.get('all') ?? { kind: 'all', id: 'all', label: '全部', entries: [] };
    }
    section.entries.push(entry);
    groups.set(section.id, section);
  }
  const visible = [pins, ...groups.values()].filter((section) => section.entries.length);
  const rank = (id: string) => ranks.get(id) ?? ranks.size;
  const pinnedRank = (id: string) => pinnedRanks.get(id) ?? pinnedRanks.size;
  for (const section of visible) {
    section.entries.sort((a, b) => {
      // Visiting a workspace must not move pins. Only explicit manual ordering
      // takes precedence over the persisted order in which they were pinned.
      if (section.kind === 'pinned')
        return (
          (view.sort === 'manual' ? rank(a.row.id) - rank(b.row.id) : 0) ||
          pinnedRank(a.row.id) - pinnedRank(b.row.id) ||
          byName(a.label, b.label) ||
          byName(a.row.id, b.row.id)
        );
      switch (view.sort) {
        case 'manual':
          return rank(a.row.id) - rank(b.row.id);
        case 'name':
          return byName(a.label, b.label);
        case 'repo':
          return byName(a.row.project.name, b.row.project.name) || byName(a.label, b.label);
        case 'recent':
          return b.activity - a.activity;
        case 'smart':
          return (
            Number(!!b.failed) - Number(!!a.failed) ||
            Number(b.unread) - Number(a.unread) ||
            Number(b.working) - Number(a.working) ||
            b.activity - a.activity
          );
      }
    });
  }
  return visible;
}

// A drop only changes the visible members of this group. Hidden/pinned rows
// keep their slots, and selected rows are moved together in rendered order.
export function reorderSidebarRows(
  order: string[],
  all: string[],
  visible: string[],
  selected: ReadonlySet<string>,
  target: string,
  after: boolean,
) {
  if (selected.has(target) || !visible.includes(target)) return order;
  const moved = visible.filter((id) => selected.has(id));
  if (!moved.length) return order;
  const rest = visible.filter((id) => !selected.has(id));
  rest.splice(rest.indexOf(target) + Number(after), 0, ...moved);
  if (rest.every((id, index) => visible[index] === id)) return order;
  const group = new Set(visible);
  const known = new Set(all);
  const full = [...new Set([...order.filter((id) => known.has(id)), ...all])];
  let cursor = 0;
  return full.map((id) => (group.has(id) ? (rest[cursor++] ?? id) : id));
}
