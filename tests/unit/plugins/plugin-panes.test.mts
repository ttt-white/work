import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allocatePluginPane,
  pluginPaneId,
  pluginSlotLimit,
  pluginTaskStatus,
  canReusePluginPane,
} from '../../../src/chat/plugins/workspace/plugin-panes.ts';
import { resizeGrid, retainPanes, showPane, visiblePanes, type PaneGrid } from '../../../src/chat/shared/lib/pane-grid.ts';
import type { PluginTaskBinding } from '../../../src/chat/plugins/workspace/plugin-panes.ts';

function fill(count: number) {
  let grid: PaneGrid = [];
  for (let i = 0; i < count; i++) grid = showPane(grid, 'user' + i, '');
  return grid;
}
const never = () => false;
const ids = (grid: PaneGrid) => visiblePanes(grid).map((cell) => cell.id);

test('Bot 自动分配只填九格剩余空间，保留所有会话、终端和文件', () => {
  assert.equal(pluginSlotLimit, 9);
  for (let occupied = 0; occupied <= 9; occupied++) {
    let grid = fill(occupied);
    const before = ids(grid);
    for (let i = 0; i < 16; i++) {
      const placed = allocatePluginPane(grid, 'bot' + i, never, never);
      assert.equal(!!placed, i < 9 - occupied);
      if (placed) grid = placed.grid;
    }
    assert.equal(ids(grid).length, 9);
    assert.deepEqual(
      ids(grid).filter((id) => id.startsWith('user')),
      before,
    );
    assert.deepEqual(
      visiblePanes(grid).flatMap((c) => c.background),
      [],
    );
  }
});

test('占用初始空白格并连续复用时保留整个后台栈和分隔条位置', () => {
  const before = resizeGrid(fill(9), 'column:user4', 0.65);
  const original = showPane(before, 'starter', 'user4');
  const placed = allocatePluginPane(original, 'bot1', (id) => id === 'starter', never)!;
  assert.deepEqual(visiblePanes(placed.grid).find((c) => c.id === 'bot1')!.background, ['starter', 'user4']);
  assert.deepEqual(visiblePanes(original).find((c) => c.id === 'starter')!.background, ['user4']);
  const next = allocatePluginPane(placed.grid, 'bot2', never, (id) => id === 'bot1')!;
  assert.equal(next.replaced, 'bot1');
  assert.deepEqual(
    retainPanes(next.grid, (id) => id !== 'bot2'),
    original,
  );
  assert.deepEqual(
    retainPanes(next.grid, (id) => id !== 'bot2' && id !== 'starter'),
    before,
  );
});

test('只有已回传、未固定且无草稿的成功任务允许复用', () => {
  const task = { status: 'completed', completedAt: 123 } as PluginTaskBinding;
  const pane = { task, pinned: false, draft: false };
  assert.equal(canReusePluginPane(pane), true);
  assert.equal(canReusePluginPane({ ...pane, pinned: true }), false);
  assert.equal(canReusePluginPane({ ...pane, draft: true }), false);
  assert.equal(canReusePluginPane({ ...pane, deliveryOpen: true }), false);
  assert.equal(canReusePluginPane({ ...pane, task: { ...task, saving: true } }), false);
  assert.equal(canReusePluginPane({ ...pane, task: { ...task, completedAt: 0 } }), false);
  for (const status of ['running', 'queued', 'waiting', 'failed', 'unconfirmed', 'cancelled', 'skipped', 'paused']) {
    assert.equal(canReusePluginPane({ ...pane, task: { ...task, status } }), false);
  }
});

test('恢复同一任务不会开第二个窗格，重试绑定到新的派发', () => {
  const ref = { runId: 'run1', taskId: 'worker1', dispatchId: 'attempt1' };
  const id = pluginPaneId(ref);
  const grid = allocatePluginPane(fill(8), id, never, never)!.grid;
  assert.equal(allocatePluginPane(grid, id, never, never)?.grid, grid);
  assert.equal(pluginPaneId({ ...ref, dispatchId: 'attempt2' }), id);
  assert.notEqual(pluginPaneId({ ...ref, runId: 'run2' }), id);
  assert.equal(pluginTaskStatus({ status: 'queued', unclaimed: true } as PluginTaskBinding), '等待接管');
  assert.equal(pluginTaskStatus({ status: 'queued', ready: true } as PluginTaskBinding), '等待窗格');
});
