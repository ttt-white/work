import type { ExecutionTaskBinding, ExecutionTaskRef } from '../../../../packages/plugin-sdk/src/sdk';
import { MAX_COLUMNS, MAX_ROWS, showPane, visiblePanes, type PaneGrid } from '../../shared/lib/pane-grid.ts';

import type { PluginPageTarget } from '../model';
export type PluginTaskBinding = ExecutionTaskBinding & { page: PluginPageTarget };
// In-memory only. A different retry or a different desktop window never
// inherits text intended for an earlier provider turn.
export const taskDrafts = new Map<string, string>();
export type PluginPane = { task: PluginTaskBinding; pinned: boolean; draft: boolean; deliveryOpen?: boolean };

// Dispatch changes on retry. Only one live pane follows the logical task.
export const pluginPaneId = (ref: ExecutionTaskRef) => 'plugin-task:' + ref.runId + ':' + ref.taskId;
export const pluginSlotLimit = MAX_COLUMNS * MAX_ROWS;
export function canReusePluginPane(pane: PluginPane) {
  return (
    !pane.pinned &&
    !pane.draft &&
    !pane.deliveryOpen &&
    !pane.task.saving &&
    pane.task.status === 'completed' &&
    pane.task.completedAt > 0
  );
}

// Plugin allocation never falls through to showPane's replace-focused behaviour.
// Keep the entire displaced stack behind a placeholder, including other projects.
export function allocatePluginPane(
  grid: PaneGrid,
  id: string,
  vacant: (id: string) => boolean,
  reusable: (id: string) => boolean,
) {
  const cells = visiblePanes(grid);
  if (cells.some((cell) => cell.id === id)) return { grid };
  const empty = cells.find((cell) => vacant(cell.id));
  const reuse = !empty && cells.length >= pluginSlotLimit ? cells.find((cell) => reusable(cell.id)) : undefined;
  if (!empty && !reuse && cells.length >= pluginSlotLimit) return undefined;
  const target = empty ?? reuse;
  const next = showPane(grid, id, '', target?.id);
  if (empty) {
    const slot = visiblePanes(next).find((cell) => cell.id === id)!;
    slot.background = [empty.id, ...slot.background];
  }
  return { grid: next, replaced: reuse?.id };
}

export const pluginTaskState: Record<string, string> = {
  verifying: '执行结束 · 等待验收',
  verification_failed: '验收失败',
  starting: '启动中',
  pausing: '正在暂停',
  draft: '待确认',
  declined: '已拒绝',
  asking: '等你回复',
  active: '进行中',
  pending: '等待依赖',
  queued: '排队中',
  blocked: '等待条件',
  ready: '等待窗格',
  running: '执行中',
  waiting: '待处理',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '已停止',
  unconfirmed: '待核实',
  stopping: '停止中',
  partial: '部分完成',
};
export function pluginTaskStatus(task: PluginTaskBinding) {
  if (task.saving) return '保存中';
  if (task.held && !task.completedAt) return task.status === 'running' || task.status === 'pausing' ? '正在暂停' : '已暂停';
  if (task.ready) return '等待窗格';
  if (task.unclaimed && task.status === 'queued') return '等待接管';
  return pluginTaskState[task.status] ?? task.status;
}
