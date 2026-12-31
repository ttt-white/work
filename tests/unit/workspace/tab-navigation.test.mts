import assert from 'node:assert/strict';
import test from 'node:test';
import { cycleTab, orderedTabs, switcherReleased, tabNavigationIntent } from '../../../src/chat/features/workspace/lib/tab-navigation.ts';
const groups = [
  {
    id: 'one',
    activeTabId: 'doc',
    tabs: [
      { id: 'pty', kind: 'terminal' },
      { id: 'doc', kind: 'file' },
      { id: 'chat', kind: 'chat' },
      { id: 'diff', kind: 'file' },
    ],
    recentTabIds: ['closed', 'pty', 'doc', 'chat', 'chat'],
  },
  { id: 'two', activeTabId: 'elsewhere', tabs: [{ id: 'elsewhere', kind: 'file' }], recentTabIds: [] },
] as const;
test('recent order ignores stale and duplicate IDs and includes other panes', () => {
  const { items, active } = orderedTabs(groups, 'one', 'mru');
  assert.deepEqual(
    items.map((x) => x.tab.id),
    ['doc', 'chat', 'pty', 'diff', 'elsewhere'],
  );
  assert.equal(cycleTab(items, active, { kind: 'recent', direction: 1 })?.tab.id, 'chat');
  assert.equal(cycleTab(items, active, { kind: 'recent', direction: -1 })?.tab.id, 'elsewhere');
  assert.equal(cycleTab(items, 'gone', { kind: 'recent', direction: -1 })?.tab.id, 'elsewhere');
  assert.deepEqual(
    orderedTabs(groups, 'one', 'mru', new Map([['elsewhere', 9]])).items.map((row) => row.tab.id),
    ['doc', 'elsewhere', 'pty', 'chat', 'diff'],
  );
  assert.equal(orderedTabs(groups, 'missing', 'sequential').items.length, 0);
});
test('strip, same-type and terminal + chat navigation match corresponding scopes', () => {
  const { items, active } = orderedTabs(groups, 'one', 'sequential');
  assert.deepEqual(
    items.map((x) => x.tab.id),
    ['pty', 'doc', 'chat', 'diff', 'elsewhere'],
  );
  assert.equal(cycleTab(items, active, { kind: 'same', direction: -1 })?.tab.id, 'elsewhere');
  assert.equal(cycleTab(items, 'pty', { kind: 'same', direction: 1 }), undefined);
  assert.equal(cycleTab(items, 'pty', { kind: 'terminal', direction: 1 })?.tab.id, 'chat');
  assert.equal(cycleTab(items, 'chat', { kind: 'terminal', direction: 1 })?.tab.id, 'pty');
  assert.equal(cycleTab(items, 'chat', { kind: 'all', direction: 1 })?.tab.id, 'diff');
  assert.equal(cycleTab(items, 'chat', { kind: 'index', index: 2 })?.tab.id, 'chat');
});
test('Control release commits, holding Control while releasing Tab continues selection, IME and extra modifiers are ignored', () => {
  const event = (key: string, extra: Partial<KeyboardEvent> = {}) => ({ key, ...extra }) as KeyboardEvent;
  assert.equal(switcherReleased(event('Tab', { ctrlKey: true })), false);
  assert.equal(switcherReleased(event('Tab', { ctrlKey: false })), true);
  assert.equal(switcherReleased(event('Control')), true);
  assert.equal(switcherReleased(event('Shift')), false);
  for (const mac of [true, false]) {
    const ctrl = { ctrlKey: true };
    const mod = mac ? { metaKey: true } : ctrl;
    assert.deepEqual(tabNavigationIntent(event('Tab', { ...ctrl, shiftKey: true }), mac), { kind: 'recent', direction: -1 });
    assert.deepEqual(tabNavigationIntent(event('2', mac ? ctrl : { altKey: true }), mac), { kind: 'index', index: 1 });
    assert.deepEqual(tabNavigationIntent(event(']', { ...mod, altKey: true }), mac), { kind: 'same', direction: 1 });
    assert.deepEqual(tabNavigationIntent(event('{', { ...mod, shiftKey: true }), mac), { kind: 'all', direction: -1 });
    for (const blocked of [
      { isComposing: true },
      { keyCode: 229 },
      { defaultPrevented: true },
      { altKey: true },
      { metaKey: true },
    ])
      assert.equal(tabNavigationIntent(event('Tab', { ...ctrl, ...blocked }), mac), null);
  }
});
