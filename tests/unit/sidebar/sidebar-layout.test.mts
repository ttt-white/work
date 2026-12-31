import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitSidebars, readSidebarLayout } from '../../../src/chat/features/sidebar/lib/sidebar-layout.ts';

test('files stay on the left while each sidebar retains its selected view', () => {
  assert.deepEqual(readSidebarLayout(), { leftSidebarView: 'files', rightSidebarTab: 'ai-vault' });
  for (const leftSidebarView of ['files', 'workspaces']) {
    for (const rightSidebarTab of ['changes', 'search', 'ai-vault']) {
      const layout = { leftSidebarView, rightSidebarTab };
      assert.deepEqual(readSidebarLayout({ ...layout, explorerSide: 'right' }), layout);
    }
  }
  assert.deepEqual(readSidebarLayout({ rightSidebarTab: [] }), readSidebarLayout());
});

test('legacy right-hand files move left and restore the previous built-in tool', () => {
  for (const previousRightTab of ['changes', 'search', 'ai-vault', 'files', undefined]) {
    const layout = readSidebarLayout({ leftSidebarView: 'workspaces', rightSidebarTab: 'files', previousRightTab });
    assert.deepEqual(layout, {
      leftSidebarView: 'files',
      rightSidebarTab: previousRightTab === 'changes' || previousRightTab === 'search' ? previousRightTab : 'ai-vault',
    });
    assert.deepEqual(readSidebarLayout(layout), layout);
  }
});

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
