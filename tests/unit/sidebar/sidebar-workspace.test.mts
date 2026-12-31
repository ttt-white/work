import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cycleWorkspace,
  orderBefore,
  projectRows,
  setWorkspaceRead,
  sidebarPreferences,
} from '../../../src/chat/features/sidebar/lib/sidebar-projects.ts';
import {
  hasSidebarFilters,
  reorderSidebarRows,
  sidebarSections,
  sidebarView,
  type SidebarEntry,
} from '../../../src/chat/features/sidebar/lib/sidebar-sections.ts';
import type { BoardCard } from '../../../src/chat/features/workspace/lib/workspace-board.ts';
import { rememberEmpty, rootState, wasEmptied } from '../../../src/chat/features/workspace/lib/workspace-root.ts';

test('a selected zero-tab root is welcome, not an unselected workspace or an empty pane', () => {
  const empty = { kind: 'group', group: { tabs: [] } } as const;
  assert.equal(rootState('', empty), 'unselected');
  assert.equal(rootState('/example/Atlas', empty), 'welcome');
  assert.equal(rootState('/example/Atlas', { kind: 'group', group: { tabs: [], launcher: true } }), 'workspace');
  assert.equal(rootState('/example/Atlas', { kind: 'group', group: { tabs: ['tab'] } }), 'workspace');
  assert.equal(rootState('/example/Atlas', { kind: 'split' }), 'workspace');
});

test('zero-tab marker is workspace-specific and contains no tab or draft data', () => {
  const entries = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      sessionStorage: {
        getItem: (key: string) => entries.get(key),
        setItem: (key: string, value: string) => entries.set(key, value),
        removeItem: (key: string) => entries.delete(key),
      },
    },
  });
  try {
    assert.equal(wasEmptied('Atlas'), false);
    rememberEmpty('Atlas', true);
    assert.equal(wasEmptied('Atlas'), true);
    assert.equal(wasEmptied('Beacon'), false);
    assert.deepEqual([...entries.values()], ['1']);
    rememberEmpty('Atlas', false);
    assert.equal(wasEmptied('Atlas'), false);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('navigation follows rendered order and wraps in either direction', () => {
  const [atlas, linked, beacon] = ['atlas', 'linked', 'beacon'].map((path) => ({ path }));
  const rows = [atlas!, linked!, beacon!];
  assert.equal(cycleWorkspace(rows, 'atlas', 1), linked);
  assert.equal(cycleWorkspace(rows, 'beacon', 1), atlas);
  assert.equal(cycleWorkspace(rows, 'atlas', -1), beacon);
  assert.equal(cycleWorkspace(rows, 'hidden', -1), beacon);
  assert.equal(cycleWorkspace([], 'atlas', 1), undefined);
});

test('project ordering is immutable and its persisted preferences reject invalid values', () => {
  const order = ['a', 'b', 'c'];
  assert.deepEqual(orderBefore(order, 'c', 'b', false), ['a', 'c', 'b']);
  assert.deepEqual(orderBefore(order, 'a', 'c', true), ['b', 'c', 'a']);
  assert.equal(orderBefore(order, 'a', 'absent', false), order);
  assert.deepEqual(order, ['a', 'b', 'c']);
  assert.deepEqual(
    sidebarPreferences({
      order: ['a', null, 'b', 'a'],
      showHiddenProjects: true,
      sortByName: 'true',
      names: { linked: 'Feature', root: false },
    }),
    {
      order: ['a', 'b'],
      collapsed: [],
      expanded: [],
      sectionCollapsed: false,
      names: { linked: 'Feature' },
      unread: [],
      view: sidebarView(null),
    },
  );
  assert.equal(sidebarPreferences({ sortByName: true }).view.projectOrder, 'manual');
  assert.deepEqual(sidebarView({ group: 'constructor', sort: 'invalid', compact: 1, projects: ['a', 'a', null] }), {
    ...sidebarView(null),
    projects: ['a'],
  });
});

function sidebarEntry(id: string, repo: string, status: string, props: Partial<SidebarEntry> = {}): SidebarEntry {
  const project = { path: '/' + repo, name: repo, branch: 'main' };
  const tree: BoardCard = {
    repository: project,
    id,
    path: project.path + '/' + id,
    name: id,
    branch: id,
    status,
    removalKey: '',
    primary: id === 'main',
    current: false,
    detached: id === 'detached',
    locked: false,
    dirty: false,
  };
  return {
    row: { ...project, id, project, tree },
    label: id,
    activity: 0,
    working: false,
    sleeping: false,
    unread: false,
    pinned: false,
    ...props,
  };
}

test('pinned worktrees appear once, before groups in column order, and respect filters', () => {
  const entries = [
    sidebarEntry('main', 'a', 'done'),
    sidebarEntry('pin', 'b', 'todo', { pinned: true }),
    sidebarEntry('detached', 'a', 'done'),
    sidebarEntry('sleep', 'a', 'todo', { sleeping: true }),
    sidebarEntry('active', 'a', 'todo', { working: true }),
  ];
  const columns = ['todo', 'empty', 'done'].map((id) => ({ id, label: id, color: 'neutral', icon: 'circle' }));
  const groups = (raw: unknown) =>
    sidebarSections(entries, columns, sidebarView(raw)).map((s) => [s.id, s.entries.map((e) => e.row.id)]);
  assert.deepEqual(groups({ group: 'workspace-status' }), [
    ['pinned', ['pin']],
    ['status:todo', ['sleep', 'active']],
    ['status:done', ['main', 'detached']],
  ]);
  assert.equal(hasSidebarFilters(sidebarView(null)), false);
  const filters = { projects: ['/a'], hidePrimary: true, hideDetached: true, hideSleeping: true };
  assert.equal(hasSidebarFilters(sidebarView(filters)), true);
  assert.deepEqual(groups(filters), [['/a', ['active']]]);
  assert.deepEqual(groups({ group: 'none', sort: 'smart' }), [
    ['pinned', ['pin']],
    ['all', ['active', 'main', 'detached', 'sleep']],
  ]);
});

test('a multi-card drop preserves visible order and the slots of hidden and pinned cards', () => {
  const order = ['a', 'hidden', 'b', 'pin', 'c', 'd'];
  const visible = ['a', 'b', 'c', 'd'];
  const selected = new Set(['d', 'b', 'hidden']);
  assert.deepEqual(reorderSidebarRows(order, order, visible, selected, 'a', false), ['b', 'hidden', 'd', 'pin', 'a', 'c']);
  assert.deepEqual(reorderSidebarRows([], order, visible, selected, 'c', true), ['a', 'hidden', 'c', 'pin', 'b', 'd']);
  assert.equal(reorderSidebarRows(order, order, visible, selected, 'b', true), order);
  assert.equal(reorderSidebarRows(order, order, visible, selected, 'pin', true), order);
  assert.deepEqual(order, ['a', 'hidden', 'b', 'pin', 'c', 'd']);
});

test('filtering projects and cards uses one projection, with aliases scoped to their owners', () => {
  const project = { path: '/example/Atlas', name: 'Harbor', branch: 'main' };
  const primary: BoardCard = {
    repository: project,
    id: 'root',
    path: project.path,
    registeredPath: project.path,
    name: 'main',
    branch: 'main',
    status: 'todo',
    removalKey: '',
    primary: true,
    current: true,
    detached: false,
    locked: false,
    dirty: false,
  };
  const linked: BoardCard = {
    ...primary,
    id: 'reader',
    path: '/worktrees/reader',
    registeredPath: '/worktrees/reader',
    name: 'feature/reader',
    branch: 'feature/reader',
    primary: false,
    current: false,
  };
  const find = (query: string) =>
    projectRows(project, primary, [primary, linked], query, { root: 'Primary Name', reader: 'Linked Name' }).map(({ id }) => id);
  assert.deepEqual(find(''), ['root', 'reader']);
  assert.deepEqual(find('primary name'), ['root']);
  assert.deepEqual(find('harbor reader'), ['reader']);
  assert.deepEqual(find('LINKED NAME'), ['reader']);
  assert.deepEqual(find('harbor'), ['root', 'reader']);
  assert.deepEqual(find('unknown'), []);
  assert.deepEqual(
    projectRows(project, undefined, [], 'folder alias', { [project.path]: 'Folder Alias' }).map(({ id }) => id),
    [project.path],
  );
});

test('unread changes are scoped to card IDs even when cards share a repository', () => {
  const unread = new Set(['linked-a', 'other']);
  const next = setWorkspaceRead(unread, ['linked-a', 'linked-b'], false);
  assert.deepEqual(next, new Set(['linked-a', 'linked-b', 'other']));
  assert.deepEqual(setWorkspaceRead(next, ['linked-a', 'linked-b'], true), new Set(['other']));
  assert.deepEqual(unread, new Set(['linked-a', 'other']));
  assert.equal(setWorkspaceRead(unread, ['linked-a'], false), unread);
});
