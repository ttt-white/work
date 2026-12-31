import type { SidebarEntry } from '../../sidebar/lib/sidebar-sections.ts';
import type { SidebarSession } from '../../sidebar/lib/sidebar-sessions.ts';
import type { BoardProject } from './workspace-board.ts';
import type { WorkspaceActivity, WorkspaceTabSummary } from '../../../store.tsx';

export type JumpAction = {
  id: string;
  kind: 'action' | 'settings';
  label: string;
  keywords: string;
  perform: () => void;
  project?: BoardProject;
};
export type JumpResult = {
  id: string;
  title: string;
  score: number;
  order: number;
  project?: BoardProject;
  secondary?: string | undefined;
} & (
  | { kind: 'workspace'; entry: SidebarEntry; match?: string | undefined }
  | { kind: 'tab'; entry: SidebarEntry; tab: WorkspaceTabSummary }
  | { kind: 'session'; entry: SidebarEntry; session: SidebarSession }
  | { kind: 'project'; project: BoardProject }
  | { kind: 'group'; group: string; project: BoardProject }
  | { kind: 'command'; action: JumpAction }
);
export type JumpSection = { title: string; rows: JumpResult[]; remaining: number };
export const jumpQueryTooLong = (value: string) => new TextEncoder().encode(value.trim()).length > 2048;
const normalize = (text: string) => text.normalize().toLowerCase();
export function jumpResults({
  entries,
  visible,
  activity,
  sessions,
  archived,
  current,
  filter,
  commands,
  query,
  meta,
  notes,
  ports,
  expanded,
}: {
  entries: SidebarEntry[];
  visible: ReadonlySet<string>;
  activity: ReadonlyMap<string, WorkspaceActivity>;
  sessions: ReadonlyMap<string, readonly SidebarSession[]>;
  archived: ReadonlySet<string>;
  current: string;
  filter: readonly string[];
  commands: JumpAction[];
  query: string;
  meta: Record<string, { group?: string | undefined }>;
  notes: Record<string, { notes?: string | undefined }>;
  ports: ReadonlyMap<string, readonly { port: number }[]>;
  expanded: Record<string, number>;
}): JumpSection[] {
  if (jumpQueryTooLong(query)) return [];
  const input = normalize(query.trim()),
    tokens = input.split(/\s+/);
  const selected = new Set(filter);
  const matches = (name: string, ...support: string[]) => {
    if (!input) return 1;
    const label = normalize(name);
    if (label === input) return 8;
    if (label.startsWith(input)) return 7;
    if (label.includes(input)) return 6;
    if (tokens.every((token) => label.includes(token))) return 5;
    const text = normalize(support.join(' '));
    if (tokens.every((token) => label.includes(token) || text.includes(token))) return 4;
    return 0;
  };
  const tabs: JumpResult[] = [],
    history: JumpResult[] = [],
    workspaces: JumpResult[] = [],
    projects: JumpResult[] = [],
    actions: JumpResult[] = [];
  const seenProjects = new Set<string>(),
    seenGroups = new Set<string>();
  for (const entry of entries) {
    const { row, label } = entry;
    const { project } = row;
    if (selected.size && !selected.has(project.path)) continue;
    const group = meta[project.path]?.group;
    const note = notes[row.id]?.notes ?? '';
    const numbers =
      ports
        .get(row.path)
        ?.map((p) => String(p.port))
        .join(' ') ?? '';
    const workspaceScore = matches(label, row.branch, project.name, row.path, note, numbers);
    if (workspaceScore && (input || (row.path !== current && visible.has(row.id)))) {
      workspaces.push({
        kind: 'workspace',
        id: 'workspace:' + row.id,
        title: label,
        entry,
        project,
        order: entry.activity,
        score: workspaceScore,
        secondary: row.branch !== label ? row.branch : undefined,
        match:
          input && normalize(note).includes(input)
            ? '评论 · ' + note
            : input && numbers.includes(input)
              ? '端口 · ' + numbers
              : undefined,
      });
    }
    const live = activity.get(row.path);
    const folder = sessions.get(row.path) ?? [];
    const records = new Map(folder.flatMap(({ agent, record }) => (agent && record ? [[agent.tabId, record] as const] : [])));
    for (const tab of live?.tabs ?? []) {
      if (tab.kind === 'chat' && archived.has('live:' + tab.tabId)) continue;
      if (!input && (tab.current || tab.kind === 'file' || !visible.has(row.id))) continue;
      const record = records.get(tab.tabId);
      const score = matches(
        tab.title,
        tab.file ?? '',
        tab.agent ?? '',
        label,
        project.name,
        record?.title ?? '',
        record?.firstPrompt ?? '',
        record?.preview ?? '',
        record?.model ?? '',
      );
      if (!score) continue;
      tabs.push({
        kind: 'tab',
        title: tab.title,
        entry,
        project,
        id: 'tab:' + tab.tabId,
        tab,
        order: tab.recency,
        score,
        secondary: tab.file ?? label,
      });
    }
    if (input) {
      for (const session of folder) {
        if (session.agent || !session.record || archived.has(session.id)) continue;
        const score = matches(
          session.title,
          session.record.firstPrompt,
          session.record.preview,
          session.record.model,
          project.name,
        );
        if (!score) continue;
        history.push({
          kind: 'session',
          id: 'session:' + session.id,
          title: session.title,
          entry,
          session,
          project,
          order: session.time,
          score,
          secondary: label,
        });
      }
    }
    if (!input || seenProjects.has(project.path)) continue;
    seenProjects.add(project.path);
    const score = matches(project.name, project.path);
    if (score)
      projects.push({
        kind: 'project',
        title: project.name,
        id: 'project:' + project.path,
        project,
        order: entry.activity,
        score,
        secondary: project.path,
      });
    if (group && !seenGroups.has(group)) {
      seenGroups.add(group);
      const groupScore = matches(group);
      if (groupScore)
        projects.push({
          kind: 'group',
          title: group,
          id: 'group:' + group,
          group,
          project,
          score: groupScore,
          order: entry.activity,
        });
    }
  }
  if (input)
    for (const action of commands) {
      if (action.project && selected.size && !selected.has(action.project.path)) continue;
      const score = matches(action.label, action.keywords, action.project?.name ?? '');
      if (score)
        actions.push({
          kind: 'command',
          id: action.kind + ':' + action.id,
          title: action.label,
          action,
          order: 0,
          score,
          secondary: action.project?.name,
        });
    }
  const sections: JumpSection[] = [];
  const add = (title: string, items: JumpResult[], cap = 50) => {
    if (!items.length) return;
    const max = cap + (expanded[title] ?? 0);
    items.sort((a, b) => b.score - a.score || b.order - a.order);
    sections.push({ title, rows: items.slice(0, max), remaining: Math.max(0, items.length - max) });
  };
  const tabLimit = input || expanded['最近的聊天和终端'] ? 50 : 6;
  add(input ? '打开标签页' : '最近的聊天和终端', tabs, tabLimit);
  const tabCount = sections[0]?.rows.length ?? 0;
  add('历史会话', history);
  add(input ? '工作空间' : '最近的工作空间', workspaces, input ? 50 : tabCount ? Math.min(5, Math.max(1, 10 - tabCount)) : 10);
  add('项目和分组', projects);
  add('操作与设置', actions);
  if (input) sections.sort((a, b) => (b.rows[0]?.score ?? 0) - (a.rows[0]?.score ?? 0));
  return sections;
}
