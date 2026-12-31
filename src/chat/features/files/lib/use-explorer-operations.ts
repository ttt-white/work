import { useLayoutEffect, useRef, useState } from 'react';
import { AppService, type WorkspaceFileAction } from '@/mygo';
import { useShell } from '@/chat/store';
import {
  fileParent,
  fileScopeOf,
  folderChain,
  inFolder,
  inverseFileAction,
  renamePath,
  topLevelEntries,
  type ExplorerRow,
} from './workspace-files';
import type { useDirectoryTree } from './use-directory-tree';

type Mode = 'undo' | 'redo';
type Batch = (WorkspaceFileAction & { expandedBeforeTrash?: string[] })[];
type History = Record<Mode, Batch[]>;
const histories = new Map<string, History>();
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

// A tab switch unmounts the tree. Keep reversible actions scoped to the original worktree and ref.
function historyFor(scope: string) {
  const saved = histories.get(scope);
  if (saved) return saved;
  const stack: History = { undo: [], redo: [] };
  histories.set(scope, stack);
  if (histories.size > 64) histories.delete(histories.keys().next().value!);
  return stack;
}

export function useExplorerOperations({
  scope,
  root,
  tree,
  select,
  onMutation,
}: {
  scope: string;
  root: string;
  tree: ReturnType<typeof useDirectoryTree>;
  select: (paths: string[], focus: boolean) => void;
  onMutation: () => void;
}) {
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const active = useRef(true);
  const disabled = busy || shell.workspaceBusy || shell.workspaceLocked || shell.gitBusy;
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const fail = (cause: unknown) => {
    if (active.current) actions.notifyToast(message(cause));
  };
  const execute = async (batch: Batch, mode?: Mode) => {
    if (!batch.length || running.current || disabled || !active.current) return false;
    running.current = true;
    setBusy(true);
    const remaining: Batch = [],
      inverse: Batch = [];
    const refresh = new Set<string>();
    const destinations: string[] = [],
      failures: string[] = [];
    let reversible = true,
      done = 0,
      newFile = '';
    try {
      for (const entry of batch) {
        const { expandedBeforeTrash, ...action } = entry;
        if (!active.current) break;
        try {
          const result = await actions.editWorkspaceItem(fileScopeOf(workspace), action);
          if (result.cancelled) {
            remaining.push(entry);
            continue;
          }
          done++;
          const reverse = inverseFileAction(action, result);
          if (reverse?.kind === 'restore') {
            // A removed directory drops out of the live tree. Only a successful
            // undo of this exact deletion should restore the expanded branches.
            inverse.unshift({ ...reverse, expandedBeforeTrash: [...tree.expanded].filter((dir) => inFolder(dir, action.path)) });
          } else if (reverse) inverse.unshift(reverse);
          else reversible = false;
          if (!active.current) continue;
          refresh.add(fileParent(action.path));
          if (action.kind !== 'trash') {
            if (action.kind === 'move') tree.moveExpansion(action.path, result.path);
            if (action.kind === 'create-file' || action.kind === 'create-folder') {
              // Nested names may create previously invisible ancestors in one operation.
              const firstNew = folderChain(result.path).find(
                (parent) => parent !== root && inFolder(parent, root) && !tree.byPath.has(parent),
              );
              if (firstNew) refresh.add(fileParent(firstNew));
            }
            refresh.add(fileParent(result.path));
            if (inFolder(result.path, root)) {
              tree.expand(fileParent(result.path));
              if (action.kind === 'restore' && expandedBeforeTrash) {
                for (const dir of expandedBeforeTrash) tree.expand(renamePath(dir, action.path, result.path));
              }
              destinations.push(result.path);
            }
            if (action.kind === 'create-file') newFile = result.path;
          }
        } catch (cause) {
          remaining.push(entry);
          failures.push(`${action.path}：${message(cause)}`);
          refresh.add(fileParent(action.path));
        }
      }
      if (done) {
        if (!reversible) histories.delete(scope);
        else {
          const history = historyFor(scope);
          if (!mode) history.redo = [];
          else {
            history[mode].pop();
            const unprocessed = batch.slice(done + remaining.length);
            if (remaining.length || unprocessed.length) history[mode].push([...remaining, ...unprocessed]);
          }
          const target = mode === 'undo' ? history.redo : history.undo;
          target.push(inverse);
          if (target.length > 50) target.shift();
        }
      }
      if (!active.current) return false;
      // Child changes also update the directory's own version in its parent's listing.
      const reads = new Set(refresh);
      for (const dir of refresh) if (dir !== root && inFolder(dir, root)) reads.add(fileParent(dir));
      for (const dir of reads) void tree.read(dir);
      if (done) {
        select(remaining.length ? remaining.map((action) => action.path) : destinations, !newFile);
        if (newFile) actions.openFile(newFile);
        onMutation();
      }
      if (failures.length)
        fail((batch.length > 1 ? `已完成 ${done} 项，${failures.length} 项失败。` : '') + failures.slice(0, 3).join('；'));
      return done === batch.length;
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  };
  const replay = (mode: Mode) => {
    const batch = histories.get(scope)?.[mode].at(-1);
    if (!batch) return false;
    void execute(batch, mode);
    return true;
  };
  const remove = (rows: ExplorerRow[]) => {
    const editable = rows.filter((row) => !row.linked && !row.symlink && row.version);
    void execute(topLevelEntries(editable).map(({ path, version }) => ({ kind: 'trash', path, version })));
  };
  const duplicate = (row: ExplorerRow) =>
    void execute([{ kind: 'duplicate', path: row.path, version: row.version, target: row.parent }]);
  const importDrop = async (dir: string, token: string) => {
    if (running.current || disabled || !active.current) return;
    running.current = true;
    setBusy(true);
    try {
      const { imported, failures } = await AppService.importWorkspaceDrop(fileScopeOf(workspace), dir, token);
      if (imported.length) histories.delete(scope);
      if (!active.current) return;
      if (imported.length) {
        tree.expand(dir);
        void tree.read(dir);
        select(imported, true);
        onMutation();
        void actions.refreshWorkspace();
      }
      if (failures.length) fail(`已导入 ${imported.length} 项，${failures.length} 项失败。${failures.slice(0, 3).join('；')}`);
    } catch (cause) {
      fail(cause);
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  };
  return { busy, disabled, execute, replay, remove, duplicate, importDrop, fail };
}
