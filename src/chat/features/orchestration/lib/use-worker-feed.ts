import { useEffect, useSyncExternalStore } from 'react';
import { isMyGo } from 'mygo-runtime';
import { AppService, events, type OrchestrationRun, type OrchestrationSummary, type WorkerActivity } from '@/mygo';
import { isRemote } from '../../../shared/lib/remote-window';
import { setParent } from '../../sidebar/lib/sidebar-worktrees';
import type { WorktreeCatalog } from '../../workspace/lib/use-worktree-catalog';
import { useShellFields } from '../../../store';

// One cursor per window. Changes that arrive during a read are drained before
// waiting for the next event, even when the dock is mounted in multiple panes.
const subscribers = new Set<() => void>();
let cursor = -1;
let rows: OrchestrationSummary[] = [];
let activity = new Map<string, WorkerActivity>();
const liveActivity = () => activity;
let running = false;
let again = false;
let stop: (() => void) | undefined;
const snapshot = () => rows;
const details = new Map<string, { revision: number | undefined; value: Promise<OrchestrationRun> }>();

export function workerDetail(row: OrchestrationSummary) {
  const cached = details.get(row.id);
  if (cached && cached.revision === row.revision) return cached.value;
  const value = AppService.readOrchestration(row.id).catch((error) => {
    if (details.get(row.id)?.value === value) details.delete(row.id);
    throw error;
  });
  if (details.size >= 32) details.delete(details.keys().next().value!);
  details.set(row.id, { revision: row.revision, value });
  return value;
}

export async function refreshWorkerFeed() {
  if (!isMyGo()) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      const batch = await AppService.orchestrationUpdates(cursor);
      if (!batch || !Array.isArray(batch.rows) || !Number.isSafeInteger(batch.cursor)) break;
      again ||= batch.more && batch.cursor > cursor;
      cursor = batch.cursor;
      const tools = batch.activity ?? [];
      if (
        activity.size !== tools.length ||
        tools.some((tool) => {
          const last = activity.get(tool.dispatchId);
          return (
            !last ||
            last.state !== tool.state ||
            last.label !== tool.label ||
            last.detail !== tool.detail ||
            last.startedAt !== tool.startedAt
          );
        })
      ) {
        activity = new Map(tools.map((tool) => [tool.dispatchId, tool]));
        subscribers.forEach((notify) => notify());
      }
      if (!batch.initial && !batch.removed.length && !batch.rows.length) continue;
      const next = new Map((batch.initial ? [] : rows).map((row) => [row.id, row]));
      if (batch.initial) details.clear();
      for (const id of batch.removed) {
        next.delete(id);
        details.delete(id);
      }
      for (const row of batch.rows) next.set(row.id, row);
      rows = Array.from(next.values()).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
      subscribers.forEach((notify) => notify());
    } while (again && subscribers.size);
  } catch {
    // Focus and the next broadcast retry without losing the previous snapshot.
  } finally {
    running = false;
  }
}
function subscribe(notify: () => void) {
  if (!isMyGo()) return () => {};
  subscribers.add(notify);
  if (subscribers.size === 1) {
    const off = events.orchestrationChanged.on(refreshWorkerFeed);
    const timer = isRemote ? window.setInterval(() => void refreshWorkerFeed(), 2000) : undefined;
    window.addEventListener('work:reconnected', refreshWorkerFeed);
    stop = () => {
      off();
      window.clearInterval(timer);
      window.removeEventListener('work:reconnected', refreshWorkerFeed);
    };
    window.addEventListener('focus', refreshWorkerFeed);
    void refreshWorkerFeed();
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      stop?.();
      window.removeEventListener('focus', refreshWorkerFeed);
    }
  };
}
export function useWorkerFeed() {
  return useSyncExternalStore(subscribe, snapshot);
}
export function useWorkerActivity() {
  return useSyncExternalStore(subscribe, liveActivity);
}

// A completed run can belong to an inactive tab. The store checks the tab and
// report identity again after the asynchronous read, before adding a message.
export function useWorkerReports({ updateDetails, refresh }: WorktreeCatalog) {
  const { actions, shell } = useShellFields('workspace', 'workspaceBusy', 'resourceBindings');
  const summaries = useWorkerFeed();
  const activeSources = summaries
    .filter((row) => row.sourceTab && shell.resourceBindings.has(row.sourceTab))
    .map((row) => row.id)
    .join(',');
  useEffect(() => {
    for (const row of summaries) {
      if (
        (!row.completedAt && !row.coordinated) ||
        !row.sourceTab ||
        !actions.workerReportNeeded(row.sourceTab, row.id, row.completedAt)
      )
        continue;
      void workerDetail(row)
        .then((run) => {
          if (
            rows.some(
              (current) => current.id === run.id && current.revision === row.revision && current.completedAt === run.completedAt,
            )
          )
            actions.publishWorkerReport(run);
        })
        .catch(() => {});
    }
  }, [summaries, actions, shell.workspace.path, shell.workspaceBusy, activeSources]);
  // Seed the same sidebar metadata as a manual worktree creation, once. Respect
  // later renames, reparenting and other edits, including in another window.
  useEffect(() => {
    const trees = summaries.flatMap((row) => row.trees ?? []);
    if (!trees.length) return;
    let added = false;
    updateDetails((previous) => {
      let next = previous;
      for (const tree of trees) {
        if (next[tree.id]) continue;
        added = true;
        next = { ...next, [tree.id]: { created: true, baseRef: tree.baseRef, ...(tree.comment ? { notes: tree.comment } : {}) } };
        if (tree.parentId) next = setParent(next, [tree.id], tree.parentId);
      }
      return next;
    });
    if (added) refresh();
  }, [summaries, refresh, updateDetails]);
}
