import assert from 'node:assert/strict';
import test from 'node:test';
import { moveRail, partitionRail, railDestinations, readRail } from '../src/chat/lib/rail-layout.ts';
import type { RailPanel } from '../src/chat/plugins/model.ts';

test('插件页参与方向键顺序和更多菜单折叠，非本机窗口没有插件页', () => {
  const prefs = readRail(null);
  const panels = [{ id: 'panel:local.notes/list', label: '便签', panel: {} }] as RailPanel[];
  const full = partitionRail(prefs, 7 * 42, false, false, true, true, panels);
  assert.deepEqual(full.items, ['workspaces', 'activity', 'automations', 'plugins', panels[0].id, 'customize', 'account']);
  const short = partitionRail(prefs, 7 * 42 - 1, false, false, true, true, panels);
  assert.deepEqual(short.folded, panels);
  assert.deepEqual(short.items, ['workspaces', 'activity', 'automations', 'plugins', 'more', 'account']);
  for (const desktop of [true, false]) {
    assert.deepEqual(
      partitionRail(prefs, 720, false, false, desktop, false, panels),
      partitionRail(prefs, 720, false, false, desktop, false),
    );
  }
});

test('old preferences restore supported desktop pages only', () => {
  const stored = readRail({
    showTasks: true,
    showArtifacts: true,
    showSkills: true,
    showPlugins: true,
    showMobile: true,
    autoHide: true,
  });
  assert.deepEqual(stored, {
    autoHide: true,
    showActivity: true,
    showBoard: true,
    showAutomations: true,
    showPlugins: true,
    order: [],
  });
  assert.deepEqual(
    railDestinations.map((row) => row.id),
    ['automations', 'plugins'],
  );
  const full = partitionRail(stored, 720, true, true);
  assert.deepEqual(full.items, [
    'workspaces',
    'activity',
    'automations',
    'plugins',
    'customize',
    'revealCurrent',
    'workspaceBoard',
    'account',
  ]);
  assert.deepEqual(full.folded, []);
});

test('导航排序保留隐藏和临时离线的插件，折叠时工作区和活动仍然可见', () => {
  const notes = { id: 'panel:local.notes/list', label: '便签', panel: {} } as RailPanel;
  const prefs = readRail({ order: ['plugins', 'account', 0, 'plugins', 'more', null] });
  assert.deepEqual(prefs.order, ['plugins']);
  const moved = moveRail(prefs, [notes], notes.id, 'workspaces');
  assert.deepEqual(moved.order, ['plugins', notes.id, 'workspaces', 'activity', 'automations']);
  const hidden = moveRail({ ...moved, showPlugins: false }, [], 'automations', 'activity');
  assert.deepEqual(partitionRail(hidden, 720, false, false).items, [
    'workspaces',
    'automations',
    'activity',
    'customize',
    'account',
  ]);
  const restored = readRail({ ...hidden, showPlugins: true });
  const short = partitionRail(restored, 5 * 42, false, false, true, true, [notes]);
  assert.deepEqual(short.items, ['plugins', 'workspaces', 'activity', 'more', 'account']);
  assert.deepEqual(
    short.folded.map((row) => row.id),
    [notes.id, 'automations'],
  );
  assert.deepEqual(partitionRail(restored, 720, false, false, true, true, [notes]).items, [
    'plugins',
    notes.id,
    'workspaces',
    'automations',
    'activity',
    'customize',
    'account',
  ]);
  assert.equal(moveRail(restored, [notes], 'plugins', 'more'), restored);
  assert.equal(moveRail(restored, [notes], 'activity', 'activity'), restored);
});

test('desktop-only pages leave no overflow affordance in the browser or when disabled', () => {
  for (const height of [160, 350, 900]) {
    const browser = partitionRail(readRail(null), height, false, false, false);
    assert.deepEqual(browser.items, ['workspaces', 'activity', 'customize', 'account']);
    assert.deepEqual(browser.folded, []);
    const minimal = partitionRail(
      readRail({ showAutomations: false, showActivity: false, showPlugins: false }),
      height,
      false,
      false,
    );
    assert.deepEqual(minimal.items, ['workspaces', 'customize', 'account']);
    assert.deepEqual(minimal.folded, []);
  }
});

test('automation folds into More only if the visible workspace controls need the available height', () => {
  const prefs = readRail(null);
  const short = partitionRail(prefs, 6 * 42, true, true);
  assert.deepEqual(short.shown, []);
  assert.deepEqual(
    short.folded.map((row) => row.id),
    ['automations', 'plugins'],
  );
  assert.deepEqual(short.items, ['workspaces', 'activity', 'more', 'revealCurrent', 'workspaceBoard', 'account']);
  const page = partitionRail(prefs, 6 * 42, false, false);
  assert.deepEqual(page.items, ['workspaces', 'activity', 'automations', 'plugins', 'customize', 'account']);
  assert.deepEqual(page.folded, []);
});
