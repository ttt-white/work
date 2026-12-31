import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allowsWorkspaceNotification,
  canParent,
  descendants,
  nestedSections,
  normalizeSourceRoot,
  setParent,
  visibilityOptions,
  visibleTree,
  worktreeDetails,
  worktreeSources,
} from '../../../src/chat/features/sidebar/lib/sidebar-worktrees.ts';
import {
  filterSummary,
  revealSidebarEntry,
  sidebarSections,
  sidebarView,
  type SidebarEntry,
} from '../../../src/chat/features/sidebar/lib/sidebar-sections.ts';
import { projectMetadata, projectRows } from '../../../src/chat/features/sidebar/lib/sidebar-projects.ts';
import type { BoardCard } from '../../../src/chat/features/workspace/lib/workspace-board.ts';

function tree(id: string, path: string, repo = '/repo'): BoardCard {
  const project = { name: repo.split('/').at(-1)!, path: repo, branch: 'dev' };
  return {
    id,
    path,
    repository: project,
    branch: id,
    name: id,
    primary: path === repo,
    current: false,
    locked: false,
    dirty: false,
    detached: false,
    removalKey: 'test',
    status: 'todo',
  };
}
function entry(card: BoardCard): SidebarEntry {
  const project = card.repository;
  return {
    row: { id: card.id, name: card.name, path: card.path, branch: card.branch, project, tree: card },
    label: card.name,
    activity: 0,
    working: false,
    sleeping: false,
    unread: false,
    pinned: false,
  };
}
const root = tree('main', '/repo'),
  other = tree('other', '/other', '/other'),
  linked = tree('feature', '/scratch/feature');

test('sidebar metadata rejects invalid links, unsafe names, misleading boolean values and unsupported images', () => {
  const data = worktreeDetails(
    JSON.parse(
      '{"__proto__":{"notes":"none"},"a":{"parent":"a","muted":"1"},"b":{"parent":"constructor"},"c":{"muted":true,"notes":"test"}}',
    ),
  );
  assert.deepEqual(data, { c: { muted: true, notes: 'test' } });
  const meta = projectMetadata({
    '/repo': {
      hidden: 1,
      image: 'data:image/svg+xml;base64,AAAA',
      color: 'url(foo)',
      displayName: '  My repo ',
      group: ' Demo ',
      pinned: true,
    },
  });
  assert.equal(meta['/repo']?.hidden, false);
  assert.equal(meta['/repo']?.image, undefined);
  assert.equal(meta['/repo']?.color, undefined);
  assert.equal(meta['/repo']?.displayName, 'My repo');
  assert.equal(meta['/repo']?.group, 'Demo');
  assert.equal(Object.hasOwn(meta['/repo']!, 'pinned'), false);
});

test('worktree lineage follows the visible parent across projects, pinning, collapse and ungrouping', () => {
  const rows = [entry(root), entry(linked), entry(other)];
  const render = (data: ReturnType<typeof worktreeDetails>, fold: string[] = []) =>
    nestedSections(sidebarSections(rows, [], sidebarView(null)), data, new Set(fold)).flatMap((section) =>
      section.entries.map((item) => [item.row.id, item.depth, item.childCount]),
    );
  let links = setParent({}, ['feature'], 'main');
  links = setParent(links, ['other'], 'feature');
  assert.deepEqual(render(links), [
    ['main', 0, 1],
    ['feature', 1, 1],
    ['other', 2, 0],
  ]);
  assert.deepEqual(render(links, ['feature']), [
    ['main', 0, 1],
    ['feature', 1, 1],
  ]);
  assert.deepEqual(render(links, ['main']), [['main', 0, 1]]);
  assert.equal(canParent(links, 'main', 'other'), false);
  assert.equal(canParent(links, 'feature', 'main'), false);
  assert.equal(setParent(links, ['main', 'feature'], 'other'), links);
  assert.deepEqual(descendants(links, 'main', new Set(['main', 'feature', 'other'])), ['feature', 'other']);
  assert.deepEqual(render(setParent(links, ['other'])), [
    ['main', 0, 1],
    ['feature', 1, 0],
    ['other', 0, 0],
  ]);
  rows[1]!.pinned = true;
  assert.deepEqual(render(links), [
    ['feature', 0, 1],
    ['other', 1, 0],
    ['main', 0, 0],
  ]);
  rows[1]!.pinned = false;
  const cycle = worktreeDetails({ ...links, main: { parent: 'other' } });
  assert.deepEqual(render(cycle), [
    ['main', 0, 0],
    ['feature', 0, 0],
    ['other', 0, 0],
  ]);
  assert.deepEqual(descendants(cycle, 'other', new Set(['main', 'feature', 'other'])), ['main', 'feature']);
  const folder = { ...entry(other), row: projectRows({ path: '/folder', name: 'Files', branch: '' }, undefined, [], '', {})[0]! };
  const sections = nestedSections(
    sidebarSections([entry(root), folder], [], sidebarView(null)),
    { main: { parent: '/folder' } },
    new Set(),
  );
  assert.deepEqual(
    sections[0]!.entries.map((item) => [item.row.id, item.depth]),
    [
      ['/folder', 0],
      ['main', 1],
    ],
  );
});

test('visibility uses exact source boundaries under any checkout of this repository, project overrides and imports', () => {
  const cards = [
    root,
    linked,
    other,
    tree('agent', '/scratch/feature/.claude/worktrees/a'),
    tree('gsd', '/repo/.gsd-workspaces/g'),
    tree('foreign', '/other/.claude/worktrees/b'),
    tree('near', '/extra-old/a'),
    tree('exact', '/extra'),
    tree('inside', '/extra/b'),
  ];
  const global = visibilityOptions({
    roots: ['/extra/', '/extra', '', 'bad', '/bad/../outside'],
    enabled: { claude: true, gsd: 'true', '/extra': true, other: false },
  });
  assert.deepEqual(global.roots, ['/extra']);
  assert.equal(normalizeSourceRoot('  '), '');
  assert.equal(normalizeSourceRoot('x/dir'), '');
  const project = visibilityOptions({ enabled: { claude: false, gsd: true } });
  const sources = worktreeSources(cards, { '/repo': { visibility: project } }, global);
  assert.deepEqual([...sources.values()], ['other', 'other', 'other', 'claude', 'gsd', 'other', 'other', 'other', '/extra']);
  const visible = cards.filter((card) => visibleTree(card, undefined, project, global, sources.get(card.id)!));
  assert.deepEqual(
    visible.map((c) => c.id),
    ['main', 'other', 'gsd', 'inside'],
  );
  for (const override of [{ created: true }, { imported: true }])
    assert.equal(visibleTree(linked, override, project, global, 'other'), true);
  assert.equal(visibleTree({ ...linked, registeredPath: linked.path }, undefined, project, global, 'other'), true);
  assert.equal(visibleTree(cards[3]!, undefined, visibilityOptions(null), global, 'claude'), true);
  const windows = tree('windows', 'C:\\TEMP\\Test\\.CLAUDE\\WORKTREES\\x', 'c:/temp/test');
  assert.equal(worktreeSources([windows], {}, global).get('windows'), 'claude');
  assert.equal(normalizeSourceRoot('c:\\'), 'c:/');
  assert.equal(normalizeSourceRoot('/e\u0301/x'), '/é/x');
});

test('muting and hiding suppress notifications independently and do not mutate the workspace record', () => {
  const data = { feature: { muted: true, notes: 'kept' } };
  const visible = [root, linked];
  assert.equal(allowsWorkspaceNotification(linked.path, linked, data, {}, visible), false);
  assert.equal(allowsWorkspaceNotification(root.path, root, data, {}, visible), true);
  assert.equal(allowsWorkspaceNotification(linked.path, linked, {}, { '/repo': { hidden: true } }, visible), false);
  assert.equal(allowsWorkspaceNotification(linked.path, linked, {}, {}, [root]), false);
  assert.equal(allowsWorkspaceNotification('/folder', undefined, { '/folder': { muted: true } }, {}, visible), false);
  assert.equal(allowsWorkspaceNotification('', undefined, {}, {}, visible), false);
  assert.deepEqual(data, { feature: { muted: true, notes: 'kept' } });
});

test('workspace options follow Orca defaults and keep the default-branch exception scoped to sleeping only', () => {
  const rows = [{ ...entry(root), sleeping: true }, { ...entry(linked), inactive: true }, entry(other)];
  assert.equal(sidebarView({ projectOrder: 'name' }).projectOrder, 'manual');
  assert.equal(sidebarView(null).sort, 'recent');
  const ids = (raw: unknown) => sidebarSections(rows, [], sidebarView(raw)).flatMap((s) => s.entries.map((e) => e.row.id));
  assert.deepEqual(ids({ hideSleeping: true }), ['main', 'other']);
  assert.deepEqual(ids({ hideSleeping: true, exceptDefault: false }), ['other']);
  assert.deepEqual(ids({ hidePrimary: true, hideSleeping: true }), []);
  assert.deepEqual(ids({ hidePrimary: true }), ['feature']);
  const view = sidebarView({ projects: ['/other'], hideSleeping: true, hideDetached: true, hidePrimary: true });
  assert.deepEqual(ids(revealSidebarEntry(view, rows[0]!)), ['main', 'other']);
  assert.deepEqual(ids(revealSidebarEntry(view, rows[1]!)), ['feature']);
  assert.deepEqual(filterSummary(view, [root.repository, other.repository]), { count: 4, clearProjects: false });
  assert.deepEqual(filterSummary(sidebarView({ projects: ['/unknown'] }), [root.repository, other.repository]), {
    count: 1,
    clearProjects: true,
  });
});

test('status groups use the same column IDs for folders and Git workspaces, falling back after column removal', () => {
  const folder = {
    ...entry(other),
    row: projectRows({ path: '/folder', name: 'Files', branch: '' }, undefined, [], '', {})[0]!,
    status: 'review',
  };
  const view = sidebarView({ group: 'workspace-status' });
  const cols = ['todo', 'review'].map((id) => ({ id, label: id, color: 'neutral', icon: 'circle' }));
  const rows = [entry(root), { ...entry(linked), row: { ...entry(linked).row, tree: { ...linked, status: 'review' } } }, folder];
  const groups = () => sidebarSections(rows, cols, view).map((s) => [s.id, s.entries.map((e) => e.row.id)]);
  assert.deepEqual(groups(), [
    ['status:todo', ['main']],
    ['status:review', ['feature', '/folder']],
  ]);
  folder.status = 'removed';
  assert.deepEqual(groups(), [
    ['status:todo', ['main', '/folder']],
    ['status:review', ['feature']],
  ]);
});
