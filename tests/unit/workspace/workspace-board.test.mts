import assert from 'node:assert/strict';
import test from 'node:test';
import {
  actionCards,
  boardPreferences,
  columnWidth,
  dropOrder,
  emptySelection,
  matchesCard,
  newColumn,
  orderedCards,
  projectCards,
  pruneCards,
  removalBlock,
  removalIssue,
  removalPlan,
  selectCards,
  type BoardCard,
} from '../../../src/chat/features/workspace/lib/workspace-board.ts';
import type { WorkspaceBoard } from '../../../src/mygo.ts';

const repo = { path: '/example/Atlas', name: 'Atlas', branch: 'main' };
function card(id: string, branch = id): BoardCard {
  return {
    id,
    removalKey: `instance-${id}`,
    path: `/example/linked/${id}`,
    name: branch,
    branch,
    status: 'todo',
    primary: false,
    current: false,
    dirty: false,
    locked: false,
    detached: false,
    repository: repo,
  };
}
const a = { ...card('a', 'main'), path: repo.path, primary: true };
const b = card('b', 'feature/reader');
const c = card('c', 'docs/检查');
const d = card('d');
const all = [a, b, c, d];
const ids = all.map((row) => row.id);
function board(repositoryPath: string, rootPath = repositoryPath): WorkspaceBoard {
  return { repositoryPath, rootPath, branches: [], truncated: false, worktrees: all };
}

test('deduplicate worktrees after navigation; retain the registered spelling and primary grouping', () => {
  const alias = { ...repo, path: '/alias' };
  const linked = { path: b.path, branch: b.branch, name: 'reader' };
  const result = projectCards([linked, alias], [board(b.path), board('/alias', repo.path)]);
  assert.deepEqual(
    result.cards.map((row) => row.id),
    ids,
  );
  assert.ok(result.cards.every((row) => row.repository === alias));
  assert.equal(result.byPath.get('/alias')?.id, 'a');
  assert.equal(result.byPath.get(b.path)?.id, 'b');
  assert.equal(result.byPath.size, 2);
  assert.equal(projectCards([linked], [board(b.path)]).cards[0]?.repository, linked);
  assert.equal(projectCards([repo], [board('/not-registered')]).cards.length, 0);
  assert.equal(projectCards([repo, linked], [board(repo.path)]).byPath.get(b.path)?.id, 'b');
});

test('query terms combine repo, name, path and branch without changing case or Unicode', () => {
  assert.equal(matchesCard(b, '  ATLAS  reader LINKED '), true);
  assert.equal(matchesCard(c, '检查 docs'), true);
  assert.equal(matchesCard(c, '检查 feature'), false);
  assert.equal(matchesCard(c, ' '), true);
});

test('hidden selected cards survive search but never participate in filtered drag or menu operations', () => {
  const first = selectCards(emptySelection(), ids, 'b', 'replace');
  const selected = selectCards(first, ids, 'd', 'toggle');
  assert.deepEqual([...first.ids], ['b']);
  assert.deepEqual(actionCards([a, b, c], selected, b), [b]);
  assert.deepEqual(actionCards(all, selected, a), [a]);
  assert.deepEqual(actionCards(all, selected, b), [b, d]);
  assert.equal(pruneCards(selected, all), selected);
  const pruned = pruneCards(selected, [a, b, c]);
  assert.deepEqual([...pruned.ids], ['b']);
  assert.equal(pruned.anchor, 'b');
  assert.deepEqual(pruneCards(selected, []), emptySelection());
  assert.deepEqual([...selectCards(selected, ids, 'b', 'toggle').ids], ['d']);
  assert.deepEqual([...selectCards(selected, ['a', 'b', 'c'], 'a', 'range').ids], ['a', 'b']);
  assert.deepEqual([...selectCards(selected, ['a', 'c'], 'c', 'range').ids], ['c']);
  assert.deepEqual([...selectCards(selected, ids, 'b', 'range').ids], ['b', 'c', 'd']);
});

test('manual order resolves rendered positions against the full lane, retaining hidden rows and other repositories', () => {
  assert.deepEqual(dropOrder(all, [b, c], [c], 'todo', 0, ['closed']), ['a', 'c', 'b', 'd', 'closed']);
  assert.deepEqual(dropOrder(all, [b, c], [b], 'todo', 2, []), ['a', 'c', 'b', 'd']);
  assert.deepEqual(dropOrder(all, all, [b, c], 'todo', 4, []), ['a', 'd', 'b', 'c']);
  assert.deepEqual(dropOrder(all, all, [b, c], 'todo', 2, []), []);
  const source = { ...d, status: 'in-progress' };
  assert.deepEqual(dropOrder([a, b, c, source], [source], [source], 'todo', 0, []), ['a', 'b', 'c', 'd']);
  assert.deepEqual(orderedCards(all, ['d', 'a']), [d, a, b, c]);
  assert.deepEqual(
    all.map((row) => row.id),
    ids,
  );
});

test('removal policy refuses primary, selected, locked, dirty and sole registered targets', () => {
  assert.match(removalBlock(a) ?? '', /主工作树/);
  for (const blocked of [{ locked: true }, { current: true }, { dirty: true }, { registeredPath: repo.path }])
    assert.ok(removalBlock({ ...b, ...blocked }));
  assert.equal(removalBlock({ ...b, registeredPath: b.path }), undefined);
});

test('batch removal checks every confirmed instance, leaves primary out, and removes nested children first', () => {
  const child = { ...d, path: `${b.path}/subproject` };
  const visible = [a, b, c, child];
  const targets = removalPlan(visible);
  assert.deepEqual(targets, [child, b, c]);
  assert.deepEqual(visible, [a, b, c, child]);
  assert.equal(removalIssue(targets, visible, removalBlock), undefined);
  assert.match(removalIssue(removalPlan([a]), visible, removalBlock) ?? '', /主工作树/);
  assert.match(removalIssue(targets, [b, c], removalBlock) ?? '', /已变化/);
  for (const update of [{ branch: 'dev' }, { removalKey: 'replaced' }, { path: '/moved' }, { detached: true }]) {
    assert.match(removalIssue(targets, [child, b, { ...c, ...update }], removalBlock) ?? '', /已变化/);
  }
  assert.match(removalIssue(targets, [child, b, { ...c, dirty: true }], removalBlock) ?? '', /未提交/);
  assert.match(removalIssue(targets, visible, (item) => (item === c ? '存在草稿' : undefined)) ?? '', /存在草稿/);
  assert.match(removalBlock({ ...b, removalKey: '' }) ?? '', /无法确认/);
});

test('preferences tolerate malformed data and column ids do not collide after deletion', () => {
  assert.deepEqual(boardPreferences(null), { width: 308, pinned: [], order: [] });
  const corrupt = JSON.parse('{"width":"304","pinned":[7,"","a","b","a",null],"order":{}}');
  assert.deepEqual(boardPreferences(corrupt), { width: 308, pinned: ['a', 'b'], order: [] });
  assert.deepEqual([NaN, Infinity, 100, 220, 308.7, 550].map(columnWidth), [308, 308, 220, 220, 309, 520]);
  const first = newColumn([]);
  assert.equal(
    newColumn([
      { ...first, id: 'status-3' },
      { ...first, id: 'status-3-2' },
    ]).id,
    'status-3-3',
  );
});
