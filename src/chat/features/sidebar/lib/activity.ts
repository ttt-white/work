import type { AutomationRun, PendingWork, PluginSnapshot, RemoteTask } from '../../../../mygo.ts';
export const activitySources = {
  agent: '智能体',
  github: 'GitHub PR',
  worker: '编排提问',
  acceptance: '任务验收',
  automation: '自动化',
  file: '文件冲突',
  remote: '远程任务',
  plugin: '插件更新',
};
export type ActivityKind = keyof typeof activitySources;
export type Issue = {
  kind: ActivityKind;
  project: string;
  id: string;
  title: string;
  detail: string;
  when: number;
  failed: boolean;
  runId?: string;
  taskId?: string;
};
export type ActivityMark = { stamp: number; read: boolean; until: number };
export type ActivityMarks = { version: 1; items: Record<string, ActivityMark> };
export function activityMarks(raw: unknown): ActivityMarks {
  const state = raw as ActivityMarks | null;
  return state?.version === 1 && state.items && typeof state.items === 'object' ? state : { version: 1, items: {} };
}
export function changeMark(prev: ActivityMarks, id: string, stamp: number, patch: Partial<ActivityMark>): ActivityMarks {
  const old = prev.items[id];
  const next = { ...prev.items };
  delete next[id];
  const keys = Object.keys(next);
  for (const key of keys.slice(0, Math.max(0, keys.length - 1999))) delete next[key];
  next[id] = { read: false, until: 0, ...(old?.stamp === stamp ? old : {}), ...patch, stamp };
  return { version: 1, items: next };
}
export const activityId = (host: string, i: Issue) => i.kind + ':' + JSON.stringify([host, i.project, i.runId ?? '', i.id]);
export function pendingActivities(
  host: string,
  work: PendingWork[],
  runs: AutomationRun[],
  plugins: PluginSnapshot | null,
  remote: RemoteTask[],
  files: Issue[],
) {
  const rows: Issue[] = [...files];
  for (const w of work) if (w.kind === 'worker' || w.kind === 'acceptance') rows.push({ ...w, kind: w.kind });
  for (const r of runs)
    if (r.status === 'dispatch_failed' || r.status === 'failed')
      rows.push({
        kind: 'automation',
        project: r.projectPath,
        id: r.id,
        taskId: r.automationId,
        title: r.name,
        when: r.completedAt || r.createdAt,
        detail: r.error || '执行失败',
        failed: true,
      });
  for (const r of remote)
    if (r.kind === 'chat' && r.failure && r.done)
      rows.push({
        kind: 'remote',
        project: r.workspace,
        id: r.id,
        title: r.prompt.slice(0, 120),
        detail: r.failure,
        when: r.startedAt,
        failed: true,
      });
  for (const p of plugins?.installed ?? [])
    if (p.updateError)
      rows.push({
        kind: 'plugin',
        project: '',
        id: p.current.manifest.key,
        title: p.current.manifest.name,
        detail: p.updateError,
        when: p.updateFailedAt || plugins!.checked,
        failed: true,
      });
  for (const c of plugins?.catalogs ?? [])
    if (c.warning)
      rows.push({
        kind: 'plugin',
        project: '',
        id: c.url,
        title: '插件目录更新失败',
        detail: c.warning,
        when: c.checked,
        failed: true,
      });
  return new Map(rows.map((i) => [activityId(host, i), i]));
}
