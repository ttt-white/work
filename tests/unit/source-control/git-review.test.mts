import { graphLanes } from '../../../src/chat/features/git-graph/lib/git-graph.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changeRows,
  fileChangeKey,
  groupChanges,
  patchRows,
  selectedChangeRange,
  splitGitPatch,
} from '../../../src/chat/features/source-control/lib/git-review.ts';

const sample = `diff --git a/name space.md b/name space.md
index abcd..ffea 100644
--- a/name space.md\t
+++ b/name space.md\t
@@ -2,3 +2,4 @@ before
 kept
---left
+++right
+extra
 kept more
@@ -40 +41 @@
-last
+end
\\ No newline at end of file
diff --git a/gone b/gone
deleted file mode 100644
--- a/gone
+++ /dev/null
@@ -1 +0,0 @@
-removed
diff --git a/原文件 b/重命名
similarity index 100%
rename from 原文件
rename to 重命名
`;
test('Git patches retain unusual names, deletions, renames, hunks and content that resembles file headers', () => {
  const sections = splitGitPatch(sample);
  assert.deepEqual(
    sections.map((s) => [s.path, s.added, s.removed, s.deleted]),
    [
      ['name space.md', 3, 2, false],
      ['gone', 0, 1, true],
      ['重命名', 0, 0, false],
    ],
  );
  assert.equal(sections[2].oldPath, '原文件');
  const side = patchRows(sections[0].raw, true);
  assert.deepEqual(side[2], {
    left: { kind: 'remove', text: '--left', before: 3 },
    right: { kind: 'add', text: '++right', after: 3 },
  });
  assert.deepEqual(side[3], { right: { kind: 'add', text: 'extra', after: 4 } });
  assert.equal(side[4].right.after, 5);
  assert.equal(side[6].right.after, 41);
  assert.equal(side.at(-1).full.kind, 'info');
  assert.deepEqual(
    patchRows(sections[0].raw, false)
      .filter((r) => r.full?.kind === 'add')
      .map((r) => r.full?.after),
    [3, 4, 41],
  );
  assert.equal(splitGitPatch('diff --git a/test b/test\nBinary files a/test and b/test differ')[0].path, 'test');
});

test('source control keeps partial changes separate, pins conflicts and selects only visible rows', () => {
  const entry = (path, status = 'modified', staged = false) => ({ path, status, staged, added: 0, removed: 0 });
  const rows = [
    entry('folder/a12'),
    entry('folder/a2'),
    entry('x', 'conflicted'),
    entry('folder/a2', 'modified', true),
    entry('new', 'untracked'),
  ];
  const areas = groupChanges(rows, '', false);
  assert.deepEqual(
    areas.map((group) => group.area),
    ['conflicts', 'changes', 'staged'],
  );
  assert.deepEqual(
    groupChanges(rows, 'a2', true).map((g) => g.area),
    ['staged', 'changes'],
  );
  const tree = changeRows('changes', areas[1].items, true, new Set());
  assert.deepEqual(
    tree.map((row) => row.key),
    ['changes:folder/', 'work:folder/a2', 'work:folder/a12', 'work:new'],
  );
  const folded = changeRows('changes', areas[1].items, true, new Set(['changes:folder/']));
  assert.deepEqual(
    folded.map((row) => row.key),
    ['changes:folder/', 'work:new'],
  );
  const visible = areas.flatMap((area) => area.items.map(fileChangeKey));
  assert.deepEqual(selectedChangeRange(visible, 'index:folder/a2', 'work:folder/a12'), [
    'work:folder/a12',
    'work:new',
    'index:folder/a2',
  ]);
  assert.deepEqual(selectedChangeRange(visible, 'missing', 'work:new'), []);
});

test('commit graph follows both merge parents back to their common commit', () => {
  const rows = graphLanes([
    { hash: 'merge', parents: ['a', 'b'] },
    { hash: 'a', parents: ['base'] },
    { hash: 'b', parents: ['base'] },
    { hash: 'base', parents: [] },
  ]);
  assert.deepEqual(
    rows[0].output.map((n) => n.id),
    ['a', 'b'],
  );
  assert.notEqual(rows[0].output[0].color, rows[0].output[1].color);
  assert.equal(rows[2].at, 1);
  assert.deepEqual(
    rows[2].output.map((n) => n.id),
    ['base', 'base'],
  );
  assert.equal(rows[3].input, rows[2].output);
  assert.equal(rows[3].at, 0);
  assert.equal(rows[3].output.length, 0);
});
