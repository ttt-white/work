import { useSyncExternalStore } from 'react';
import { AppService } from '@/mygo';
import type { FileTabState } from '@/chat/store';

type Session = {
  path: string;
  environment: string;
  handle: string;
  controller: AbortController | null;
  current: number | null;
  interrupting: boolean;
  trustedSource: string | null;
  error: string;
};
const empty: Session = {
  path: '',
  environment: '',
  handle: '',
  controller: null,
  current: null,
  interrupting: false,
  trustedSource: null,
  error: '',
};
const sessions = new WeakMap<FileTabState, Session>();
const active = new Set<FileTabState>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function snapshot(tab: FileTabState) {
  return sessions.get(tab) ?? empty;
}
export function useNotebookSession(tab: FileTabState) {
  return useSyncExternalStore(subscribe, () => snapshot(tab));
}
export function notebookRun(tab: FileTabState) {
  return snapshot(tab).controller;
}
export function notebookBusy(tab: FileTabState) {
  return !!notebookRun(tab);
}
export function notebookOpen(tab: FileTabState) {
  return active.has(tab);
}
// Only carry trust forward for an edit made in the notebook UI. A refresh
// from disk or a replacement in the raw editor must go through review again.
export function trackNotebookEdit(tab: FileTabState, previous: string, next: string) {
  const state = snapshot(tab);
  if (
    state.handle &&
    !state.controller &&
    state.path === tab.path &&
    state.trustedSource === previous &&
    (tab.draft ?? tab.content) === next
  )
    update(tab, { trustedSource: next });
}
export function useRunningNotebooks() {
  return useSyncExternalStore(subscribe, () => Array.from(active).some(notebookBusy));
}

function update(tab: FileTabState, patch: Partial<Session>) {
  const next = { ...snapshot(tab), ...patch, path: tab.path };
  sessions.set(tab, next);
  if (next.handle || next.controller) active.add(tab);
  else active.delete(tab);
  listeners.forEach((fn) => fn());
}
const shutdown = (handle: string) => AppService.stopNotebookKernel(handle).catch(() => {});
export function closeNotebook(tab: FileTabState, environment = snapshot(tab).environment) {
  const { controller, handle } = snapshot(tab);
  controller?.abort();
  if (handle) void shutdown(handle);
  update(tab, { ...empty, environment });
}
// Switching tabs and splitting a pane do not remove a document. Closing a
// group, replacing a preview, a rename or changing a file's kind can do so.
export function releaseClosedNotebooks(find: (id: string) => FileTabState | null) {
  for (const tab of active) {
    if (find(tab.id) !== tab || tab.path !== snapshot(tab).path || tab.documentPreview) closeNotebook(tab, '');
  }
}
export function interruptNotebook(tab: FileTabState) {
  const { controller, handle } = snapshot(tab);
  if (!handle) return closeNotebook(tab);
  update(tab, { interrupting: true });
  void AppService.interruptNotebookCell(handle).catch(() => {
    if (controller === snapshot(tab).controller) closeNotebook(tab);
  });
}

type Cell = { index: number; code: string };
export async function runNotebook(
  tab: FileTabState,
  environment: string,
  source: string,
  cells: Cell[],
  apply: (content: string, index: number, raw: string) => { next: string; ok: boolean },
) {
  if (notebookBusy(tab) || !environment || tab.readOnly || tab.documentPreview || (tab.draft ?? tab.content) !== source) return;
  const controller = new AbortController();
  const { signal } = controller;
  let handle = snapshot(tab).handle;
  const path = tab.path;
  let expected = source;
  update(tab, { environment, controller, error: '', current: null, interrupting: false });
  const verifySource = () => {
    if (tab.path !== path || tab.documentPreview || (tab.draft ?? tab.content) !== expected)
      throw new Error('笔记本已变更，已停止排队的单元格。请核对内容后重试');
  };
  try {
    if (!handle) {
      handle = await AppService.startNotebookKernel.with({ signal })(tab.projectPath, path, environment, true);
      if (signal.aborted) {
        void shutdown(handle);
        return;
      }
      update(tab, { handle });
    }
    verifySource();
    update(tab, { trustedSource: source });
    for (const cell of cells) {
      if (signal.aborted || snapshot(tab).interrupting) break;
      verifySource();
      update(tab, { current: cell.index });
      const raw = await AppService.runNotebookCell.with({ signal })(handle, cell.code);
      if (signal.aborted) return;
      verifySource();
      const { next, ok } = apply(expected, cell.index, raw);
      expected = next;
      update(tab, { trustedSource: next });
      if (!ok) break;
    }
  } catch (err) {
    if (!signal.aborted) {
      if (handle) void shutdown(handle);
      update(tab, { handle: '', trustedSource: null, error: err instanceof Error ? err.message : '运行笔记本失败' });
    }
  } finally {
    if (!signal.aborted) update(tab, { controller: null, current: null, interrupting: false });
  }
}
