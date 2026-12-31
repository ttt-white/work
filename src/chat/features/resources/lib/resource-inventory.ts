import type { ResourceSession, ResourceSnapshot } from '@/mygo';

// The status bar only needs session bindings and counts. Keep process grouping
// and metrics formatting in the on-demand resource panel.
export type ResourceBinding = {
  path: string;
  branch: string;
  title: string;
  groupId: string;
  tabId: string;
  paneId?: string;
  canRestart?: boolean;
};
export type ResourceRow = ResourceSession & { title: string; binding: ResourceBinding | undefined; orphan: boolean };
export type ResourceSort = 'name' | 'cpu' | 'memory';

export function projectResources(snapshot: ResourceSnapshot | undefined, bindings: ReadonlyMap<string, ResourceBinding>) {
  const rows: ResourceRow[] = [];
  for (const session of snapshot?.sessions ?? []) {
    const binding = session.otherWindow ? undefined : bindings.get(session.kind === 'chat' ? session.tabId : session.id);
    const orphan =
      session.kind === 'pty' &&
      !binding &&
      !session.attached &&
      !session.otherWindow &&
      !session.agent &&
      !!snapshot &&
      snapshot.observedAt - session.startedAt >= 3000;
    const title = binding?.title || session.agent || session.process || session.id;
    rows.push({ ...session, binding, title, orphan });
  }
  return rows;
}

export function toggleResourceKey(set: ReadonlySet<string>, key: string) {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}
