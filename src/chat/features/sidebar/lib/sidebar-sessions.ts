import type { SessionRecord } from '../../../../mygo.ts';
import type { WorkspaceActivity } from '../../../store.tsx';
import { vaultPreviewText } from './vault-view.ts';

type OpenSession = WorkspaceActivity['agents'][number];
export type SidebarSession = {
  id: string;
  path: string;
  title: string;
  time: number;
  current: boolean;
  agent?: OpenSession;
  record?: SessionRecord;
};

export const sessionKey = ({ path, id }: SidebarSession) => JSON.stringify([path, id]);
export const newestSession = (a: SidebarSession, b: SidebarSession) => b.time - a.time;

// A tab may have both a live snapshot and an indexed source. Match within its
// checkout only, and keep distinct tabs (including drafts) individually reachable.
export function sidebarSessions(
  history: readonly SessionRecord[],
  activity: ReadonlyMap<string, WorkspaceActivity>,
  archived: ReadonlySet<string>,
) {
  const byPath = new Map<string, SidebarSession[]>();
  const indexed = new Map<string, Map<string, SessionRecord>>();
  for (const record of history) {
    if (!record.projectPath || archived.has(record.id)) continue;
    const records = indexed.get(record.projectPath) ?? new Map<string, SessionRecord>();
    records.set(record.id, record);
    indexed.set(record.projectPath, records);
  }
  for (const path of new Set([...indexed.keys(), ...activity.keys()])) {
    const records = indexed.get(path);
    const workspace = activity.get(path);
    const current = workspace?.tabs.find((tab) => tab.current)?.tabId;
    const rows: SidebarSession[] = [];
    const sources = new Set<string>();
    for (const agent of workspace?.agents ?? []) {
      if (agent.untouchedStarter) continue;
      const liveId = 'live:' + agent.tabId;
      if (archived.has(liveId) || (agent.sourceId && archived.has(agent.sourceId))) continue;
      const source = agent.sourceId && !sources.has(agent.sourceId) ? agent.sourceId : undefined;
      const record = (source && records?.get(source)) || records?.get(liveId);
      if (source) sources.add(source);
      rows.push({
        path,
        id: source ?? liveId,
        agent,
        current: agent.tabId === current,
        title: vaultPreviewText(agent.title || record?.title || '') || '新会话',
        time: Math.max(agent.latest ?? 0, record?.updatedAt ?? 0),
        ...(record && { record }),
      });
      records?.delete(liveId);
      if (source) records?.delete(source);
    }
    for (const record of records?.values() ?? []) {
      rows.push({
        path,
        id: record.id,
        record,
        current: false,
        time: record.updatedAt,
        title: vaultPreviewText(record.title || record.firstPrompt || '') || '未命名会话',
      });
    }
    if (rows.length) byPath.set(path, rows.sort(newestSession));
  }
  return byPath;
}

export function visibleSessions(rows: readonly SidebarSession[], limit: number) {
  const visible = rows.slice(0, limit);
  if (rows.length > limit && !visible.some((row) => row.current)) {
    const current = rows.find((row) => row.current);
    if (current) visible[limit - 1] = current;
  }
  return visible;
}
