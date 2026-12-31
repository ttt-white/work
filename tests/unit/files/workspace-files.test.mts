import test from 'node:test';
import assert from 'node:assert/strict';
import {
  explorerRows,
  fileNameError,
  folderChain,
  immediateEntries,
  inFolder,
  inverseFileAction,
  isMarkdown,
  markdownTemplateName,
  mergeDirectoryEntries,
  renamePath,
  selectedEntries,
  sortEntries,
} from '../../../src/chat/features/files/lib/workspace-files.ts';
const entry = (path: string, directory = false, ignored = false) => ({ path, directory, ignored, version: '1', symlink: false });
const options = { dotfiles: true, ignored: true, compact: true };

test('merging watch events drops missing paths, reorders replacements and preserves the previous snapshot', () => {
  const before = sortEntries([entry('a'), entry('b'), entry('file2'), entry('file10'), entry('old', true)]);
  const snapshot = structuredClone(before);
  const incoming = [entry('file3'), entry('a', true), entry('old'), entry('file2', false, true)];
  const changed = new Set(['a', 'b', 'old', 'file2', 'file3']);
  const after = mergeDirectoryEntries(before, changed, incoming);
  assert.deepEqual(after, sortEntries([...incoming, entry('file10')]));
  assert.deepEqual(before, snapshot);
  assert.equal(
    after.find((row) => row.path === 'file10'),
    before.find((row) => row.path === 'file10'),
  );
  const link = { ...entry('z', true), symlink: true };
  assert.deepEqual(
    mergeDirectoryEntries([...before, link], new Set(['a']), []),
    sortEntries([...before.filter((row) => row.path !== 'a'), link]),
  );
});

test('a refreshed directory preserves numeric order across shuffled reads, type changes and small or large deltas', () => {
  const before = sortEntries(Array.from({ length: 500 }, (_, i) => entry('dir/file' + i, i % 13 === 0)));
  const original = before.slice();
  for (const count of [0, 1, 10, 100]) {
    const incoming = before
      .filter((row) => !row.path.endsWith('9'))
      .map((row) => ({
        ...row,
        version: '2',
        directory: row.path === 'dir/file8' || (row.directory && row.path !== 'dir/file13'),
      }))
      .reverse();
    for (let i = 0; i < count; i++) incoming.push(entry('dir/新增 ' + i, i % 2 === 0));
    assert.deepEqual(sortEntries(incoming, before), sortEntries(incoming.slice()));
    assert.deepEqual(before, original);
  }
});

test('directory projection retains empty folders, hidden and ignored controls, numeric order and compact chains', () => {
  const tree = new Map([
    ['', sortEntries([entry('file10'), entry('file2'), entry('tmp', true, true), entry('src', true), entry('.hidden')])],
    ['src', [entry('src/ui', true)]],
    ['src/ui', [entry('src/ui/main.ts')]],
    ['tmp', []],
  ]);
  const rows = explorerRows(tree, new Set(['src', 'src/ui', 'tmp']), options);
  assert.deepEqual(
    rows.map((row) => row.label),
    ['src/ui', 'main.ts', 'tmp', '.hidden', 'file2', 'file10'],
  );
  assert.equal(rows[1]?.depth, 1);
  assert.equal(rows[1]?.parent, 'src/ui');
  assert.deepEqual(
    selectedEntries(rows, new Set(['src/ui', 'src/ui/main.ts', 'file2'])).map((item) => item.path),
    ['src/ui', 'file2'],
  );
  assert.deepEqual(
    explorerRows(tree, new Set(['src']), { dotfiles: false, ignored: false, compact: false }).map((r) => r.path),
    ['src', 'src/ui', 'file2', 'file10'],
  );
});
test('fallback exposes more than 800 rows and only the direct children', () => {
  const entries = immediateEntries(
    ['.git/config', 'folder/sub/file', ...Array.from({ length: 1200 }, (_, i) => `file-${i}`)],
    '',
  );
  assert.equal(entries.length, 1201);
  assert.equal(entries[0]?.path, 'folder');
  assert.equal(entries[0]?.directory, true);
  assert.deepEqual(folderChain('a/b/c/d.md'), ['a', 'a/b', 'a/b/c']);
  assert.equal(inFolder('ab/foo', 'a'), false);
  assert.equal(renamePath('ab/foo', 'a', 'c'), 'ab/foo');
  assert.equal(renamePath('a/foo', 'a', 'c'), 'c/foo');
  for (const invalid of ['.Git', '.', '..', 'x/y', 'x\\y', '\0']) assert.ok(fileNameError(invalid));
  assert.equal(fileNameError('新建文件.md'), '');
});
test('undo targets only the receipt, path and version returned by the completed action', () => {
  const result = { path: 'out', version: 'done', restoreId: 'only-this' };
  assert.deepEqual(inverseFileAction({ kind: 'move', path: 'in', version: 'old' }, result), {
    kind: 'move',
    path: 'out',
    target: 'in',
    version: 'done',
  });
  assert.deepEqual(inverseFileAction({ kind: 'trash', path: 'out' }, result), {
    kind: 'restore',
    path: 'out',
    version: 'only-this',
  });
  assert.equal(inverseFileAction({ kind: 'trash', path: 'out' }, { ...result, restoreId: '' }), undefined);
  assert.equal(inverseFileAction({ kind: 'duplicate', path: 'in' }, result), undefined);
});
test('template naming matches the Markdown picker', () => {
  assert.equal(markdownTemplateName('team/daily__notes-v2.MDX'), 'Daily notes v2');
  assert.equal(isMarkdown('daily.markdown'), true);
  assert.equal(isMarkdown('md.txt'), false);
});
