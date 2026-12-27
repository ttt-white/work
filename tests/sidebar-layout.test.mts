import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fitSidebars,
  readSidebarLayout,
  selectLeftView,
  selectRightTool,
  type RightTool,
} from '../src/chat/lib/sidebar-layout.ts';

test('default layout and legacy preferences have just one file tree', () => {
  assert.deepEqual(readSidebarLayout(), {
    leftSidebarView: 'files',
    explorerSide: 'left',
    rightSidebarTab: 'ai-vault',
    previousRightTab: 'ai-vault',
  });
  assert.deepEqual(readSidebarLayout({ rightSidebarTab: 'files' }), {
    leftSidebarView: 'workspaces',
    explorerSide: 'right',
    rightSidebarTab: 'files',
    previousRightTab: 'ai-vault',
  });
  assert.equal(readSidebarLayout({ rightSidebarTab: 'changes' }).rightSidebarTab, 'changes');
  assert.equal(readSidebarLayout({ leftSidebarView: 'workspaces' }).leftSidebarView, 'workspaces');
  assert.deepEqual(
    readSidebarLayout({ explorerSide: 'right', leftSidebarView: 'files', rightSidebarTab: [], previousRightTab: 'files' }),
    readSidebarLayout(),
  );
});

for (const tab of ['changes', 'search', 'ai-vault'] as RightTool[]) {
  test('moving the explorer twice preserves the last ' + tab + ' selection even across reloads', () => {
    const original = selectRightTool(readSidebarLayout(), tab);
    const right = selectRightTool(original, 'files');
    assert.equal(right.previousRightTab, tab);
    assert.equal(right.leftSidebarView, 'workspaces');
    assert.deepEqual(selectRightTool(right, 'files'), right);
    assert.deepEqual(selectLeftView(readSidebarLayout(right), 'files'), original);
    const hidden = selectRightTool(right, tab);
    assert.equal(readSidebarLayout(hidden).explorerSide, 'right');
    assert.deepEqual(selectLeftView(hidden, 'files'), original);
    assert.deepEqual(selectLeftView(selectLeftView(original, 'workspaces'), 'files'), original);
  });
}

const wide = { sidebarOpen: true, sidebarWidth: 420, rightSidebarOpen: true, rightSidebarWidth: 350 };

test('fitting desktop sidebars always leaves the workbench 320px and restores requested widths', () => {
  for (const rail of [0, 40]) {
    for (const activity of [0, 40]) {
      for (const priority of ['left', 'right'] as const) {
        for (const width of [761, 779, 780, 800, 819, 820, 1179, 1280, 1440, 4096]) {
          const layout = fitSidebars(wide, { width, rail, activity }, priority);
          const left = layout.sidebarOpen ? layout.sidebarWidth : 0;
          const right = layout.rightSidebarOpen ? layout.rightSidebarWidth + activity : 6;
          assert.ok(width - rail - left - right >= 320);
          assert.ok(layout.sidebarWidth >= 200 && layout.sidebarWidth <= layout.sidebarMaxWidth);
          assert.ok(layout.rightSidebarWidth >= 220 && layout.rightSidebarWidth <= layout.rightSidebarMaxWidth);
          const both = width >= rail + activity + 200 + 220 + 320;
          assert.equal(layout.sidebarOpen, both || priority === 'left');
          assert.equal(layout.rightSidebarOpen, both || priority === 'right');
          if (width >= 1280) {
            assert.equal(layout.sidebarWidth, 420);
            assert.equal(layout.rightSidebarWidth, 350);
          }
        }
      }
    }
  }
});

test('mobile drawers reserve a dismiss area but do not subtract desktop rails or content', () => {
  const mobile = fitSidebars(wide, { width: 360, rail: 40, activity: 40 }, 'right');
  assert.equal(mobile.sidebarOpen, false);
  assert.equal(mobile.rightSidebarWidth, 280);
  assert.equal(fitSidebars(wide, { width: 760, rail: 40, activity: 0 }, 'right').rightSidebarWidth, 350);
});
