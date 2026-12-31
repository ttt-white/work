export type DebugEntry = { at: number; kind: '加载' | '调用' | '事件' | '错误'; name: string; ms: number };
const listeners = new Map<string, Set<(entry: DebugEntry) => void>>();
const names = new Set([
  'frame',
  'react',
  'hello',
  'storage.get',
  'storage.set',
  'storage.delete',
  'storage.keys',
  'settings.get',
  'settings.changed',
  'storage.changed',
  'workspace.changed',
  'worklog.changed',
  'agent.status.changed',
  'panel.post',
  'plugin.request',
  'editor.save',
  'editor.flush',
  'page.closed',
  'work.openPage',
  'worklog.edit',
  'model.list',
  'model.begin',
  'project.select',
  'project.linksChanged',
  'model.generate',
  'worklog.generate',
  'worklog.openSource',
]);
export function subscribeDebug(scope: string, fn: (entry: DebugEntry) => void) {
  const set = listeners.get(scope) ?? new Set();
  listeners.set(scope, set);
  set.add(fn);
  return () => {
    set.delete(fn);
    if (!set.size) listeners.delete(scope);
  };
}
export function tracePlugin(scope: string, kind: DebugEntry['kind'], name: unknown, elapsed = 0) {
  const set = listeners.get(scope);
  if (!set) return;
  const entry = {
    at: Date.now(),
    kind,
    name: typeof name === 'string' && names.has(name) ? name : '其他',
    ms: Math.round(elapsed),
  };
  set.forEach((fn) => fn(entry));
}
export function diagnosticReport(entries: DebugEntry[], bytes: number, issues: number, running: boolean) {
  return JSON.stringify(
    {
      version: 1,
      bytes,
      issues,
      running,
      events: entries.slice(-100).map(({ at, kind, name, ms }) => ({ at, kind, name: names.has(name) ? name : '其他', ms })),
    },
    null,
    2,
  );
}
