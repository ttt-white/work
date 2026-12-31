import assert from 'node:assert/strict';
import test from 'node:test';
import {
  navigateExplorer,
  selectExplorerPath,
  singleSelection,
  updateSelectionPaths,
} from '../../../src/chat/features/files/lib/explorer-selection.ts';
import {
  prepareNameResults,
  prepareSearchNames,
  searchNameRanges,
  textRowOffsets,
  textSearchRows,
  virtualTextIndexes,
} from '../../../src/chat/features/files/lib/search-navigation.ts';
import { absoluteFilePath, edgeScroll, moveTargets, terminalDropText, workspaceFileUri } from '../../../src/chat/features/workspace/lib/workspace-drag.ts';
import {
  createNameError,
  explorerIndex,
  explorerRows,
  folderIncludePattern,
  renamePath,
  explorerListingChanges,
  hasWorktreeFile,
} from '../../../src/chat/features/files/lib/workspace-files.ts';

const entry = (path: string, directory = true) => ({
  path,
  directory,
  identity: 'id-' + path,
  version: 'v1',
  ignored: false,
  symlink: false,
});
const dirs = new Map([
  ['', [entry('a'), entry('f'), entry('g.md', false)]],
  ['a', [entry('a/b')]],
  ['a/b', [entry('a/b/c')]],
  ['a/b/c', [entry('a/b/c/d'), entry('a/b/c/e.ts', false)]],
]);
const expanded = new Set(['a', 'a/b', 'a/b/c']);
const options = { dotfiles: true, ignored: true, compact: true };
const rows = explorerRows(dirs, expanded, options);
const { byPath, indexes } = explorerIndex(rows);

test('refresh invalidates only removed, replaced, relinked or retargeted directories', () => {
  const original = [
    entry('kept'),
    entry('removed'),
    entry('replaced'),
    entry('file'),
    entry('new-link'),
    entry('linked-tree'),
    { ...entry('link'), symlink: true },
    { ...entry('kept-link'), symlink: true },
    entry('doc', false),
  ];
  const updated = [
    { ...entry('kept'), version: 'changed-child' },
    { ...entry('replaced'), identity: 'different' },
    entry('file', false),
    { ...entry('new-link'), symlink: true },
    { ...entry('linked-tree'), linked: true },
    { ...entry('link'), symlink: true, version: 'retargeted' },
    { ...entry('kept-link'), symlink: true },
  ];
  const { invalidated, stale } = explorerListingChanges(original, updated);
  assert.deepEqual([...invalidated], ['removed', 'replaced', 'file', 'new-link', 'linked-tree', 'link']);
  for (const path of ['doc', 'file', 'removed', 'removed/deep', 'replaced/child', 'linked-tree/child'])
    assert.ok(stale(path), path);
  for (const path of ['replaced', 'kept', 'kept/child', 'kept-link', 'removed-sibling']) assert.equal(stale(path), false, path);
});

test('差异只跟随工作目录中仍存在或已重新创建的文件', () => {
  const removed = { staged: true, status: 'deleted', path: 'old.txt' };
  const rename = { staged: true, status: 'renamed', path: 'name.txt', oldPath: 'old.txt' };
  const added = { staged: false, status: 'untracked', path: 'old.txt' };
  assert.equal(hasWorktreeFile('old.txt', [removed]), false);
  assert.equal(hasWorktreeFile('old.txt', [rename]), false);
  assert.equal(hasWorktreeFile('name.txt', [rename]), true);
  assert.equal(hasWorktreeFile('old.txt', [added, removed]), true);
  assert.equal(hasWorktreeFile('old.txt', [rename, added]), true);
});

test('compact rows expose each segment and keep navigation anchored at the visible root', () => {
  assert.deepEqual(
    rows.map((r) => r.label),
    ['a/b/c', 'd', 'e.ts', 'f', 'g.md'],
  );
  assert.equal(indexes.get('a/b'), 0);
  const nav = (path: string, key: string, shift = false) => navigateExplorer(rows, indexes.get(path) ?? -1, path, key, shift);
  assert.deepEqual(nav('a', 'ArrowRight'), { path: 'a/b' });
  assert.deepEqual(nav('a/b', 'ArrowLeft'), { path: 'a' });
  assert.deepEqual(nav('a/b/c', 'ArrowLeft', true), { path: 'a/b/c', expanded: false });
  assert.deepEqual(nav('a/b/c', 'ArrowRight'), { path: 'a/b/c/d' });
  assert.deepEqual(nav('a/b/c/e.ts', 'ArrowLeft'), { path: 'a/b/c' });
  assert.deepEqual(nav('f', 'ArrowRight'), { path: 'f', expanded: true });
  assert.equal(nav('f', 'ArrowLeft'), undefined);
  assert.deepEqual(nav('', 'PageUp'), { path: 'g.md' });
  assert.deepEqual(nav('', 'PageDown'), { path: 'a/b/c' });
  assert.deepEqual(nav('g.md', 'ArrowDown'), { path: 'g.md' });
  assert.equal(navigateExplorer([], 0, '', 'End', false), undefined);
  const scoped = explorerRows(dirs, expanded, options, 'a/b/c');
  assert.equal(navigateExplorer(scoped, 0, 'a/b/c/d', 'ArrowLeft', false), undefined);
  assert.equal(explorerRows(dirs, expanded, options, '', 'a/b')[0]?.label, 'a');
  assert.equal(explorerRows(dirs, expanded, options, '', '', new Map([['a', '错误']]))[0]?.label, 'a');
});

test('additive ranges, toggles and directory renames preserve selection and anchor', () => {
  const original = singleSelection('g.md');
  const ctrl = selectExplorerPath(original, byPath, 'a/b/c/d', false, true);
  const range = selectExplorerPath(ctrl, byPath, 'a/b/c/e.ts', true, true);
  assert.deepEqual(range.paths, new Set(['g.md', 'a/b/c/d', 'a/b/c/e.ts']));
  assert.equal(range.anchor, 'a/b/c/d');
  assert.deepEqual(original, singleSelection('g.md'));
  const next = selectExplorerPath(range, byPath, 'a/b/c/e.ts', false, true);
  assert.equal(next.active, 'a/b/c/d');
  assert.deepEqual(selectExplorerPath(next, byPath, 'a/b/c/d', true, false), singleSelection('a/b/c/d'));
  const moved = updateSelectionPaths(range, (p) => renamePath(p, 'a', 'moved'));
  assert.equal(moved.anchor, 'moved/b/c/d');
  assert.equal(moved.active, 'moved/b/c/e.ts');
  assert.deepEqual(
    updateSelectionPaths(moved, (p) => (p.startsWith('moved/') ? '' : p)),
    original,
  );
  assert.deepEqual(selectExplorerPath(singleSelection('missing'), byPath, 'f', true, false), singleSelection('f'));
});

test('nested create validation and literal folder filters protect every path segment', () => {
  for (const bad of ['', '/test', 'a/', 'a//b', 'a/../b', 'a/.git/f', 'a/./x', 'bad\\name', 'bad\nname', '文'.repeat(86)])
    assert.ok(createNameError(bad), bad);
  assert.equal(createNameError('项目 1/文件.md'), '');
  assert.equal(folderIncludePattern(''), '');
  assert.equal(folderIncludePattern('a/[1],{b}!'), String.raw`a/\[1\]\,\{b\}\!/**`);
});

test('moves include each parent once and never target the same folder, a descendant or a link', () => {
  const folder = byPath.get('a')!,
    child = byPath.get('a/b')!,
    doc = byPath.get('g.md')!;
  assert.deepEqual(moveTargets([folder, child, doc], 'f'), [
    { kind: 'move', path: 'a', target: 'f/a', version: 'v1' },
    { kind: 'move', path: 'g.md', target: 'f/g.md', version: 'v1' },
  ]);
  assert.deepEqual(moveTargets([folder, child], 'a/b/c'), []);
  assert.deepEqual(moveTargets([doc], ''), []);
  assert.deepEqual(
    moveTargets(
      [
        { ...doc, linked: true },
        { ...folder, symlink: true },
      ],
      'f',
    ),
    [],
  );
  assert.equal(edgeScroll(0, 120, 80, 1), 0);
  assert.equal(edgeScroll(300, 400, 100, 100), 300);
  assert.equal(edgeScroll(44, 460, 200, 100), 44);
  assert.ok(edgeScroll(44, 460, 200, 185) > 44);
});

test('file drags preserve spaces, Unicode, shell quoting, drive letters and UNC hosts', () => {
  assert.equal(absoluteFilePath('/root/', 'a b'), '/root/a b');
  assert.equal(absoluteFilePath('C:\\src\\', 'dir/a.txt'), 'C:\\src\\dir\\a.txt');
  assert.equal(workspaceFileUri('C:\\src\\a #.md'), 'file:///C:/src/a%20%23.md');
  assert.equal(workspaceFileUri('\\\\host\\dir\\a.md'), 'file://host/dir/a.md');
  assert.equal(workspaceFileUri('/tmp/文?'), 'file:///tmp/%E6%96%87%3F');
  assert.equal(terminalDropText(["/tmp/it's ok", '/a']), "'/tmp/it'\\''s ok' /a");
  assert.equal(terminalDropText(['C:\\a b\\c'], true), '"C:\\a b\\c"');
  assert.equal(terminalDropText(['/safe', '/bad\nline']), '');
});

test('normalization maps filename highlights back to the unmodified UTF-16 text', () => {
  const name = '文件/Cafe\u0301-İ.md';
  assert.deepEqual(prepareSearchNames([name, 'elsewhere.md', name])('CAFÉ 文件'), [name]);
  const selected = searchNameRanges(name, 'md café i 文件').map(({ start, end }) => name.slice(start, end));
  assert.deepEqual(selected, ['文件', 'Cafe\u0301', 'İ', 'md']);
  assert.deepEqual(searchNameRanges(name, 'missing'), []);
});

test('mixed-height search results keep just the viewport and the active option mounted', () => {
  const matches = Array.from({ length: 2000 }, (_, i) => ({
    kind: 'content',
    path: i < 1000 ? 'a' : 'b',
    line: i + 1,
    column: 1,
    preview: 'text',
    previewStart: 0,
    previewLength: 4,
  }));
  const offsets = textRowOffsets(textSearchRows(matches, new Set()));
  assert.equal(offsets.at(-1), 40056);
  assert.deepEqual(virtualTextIndexes(offsets, 20028, 28, 0, 0), [0, 1001, 1002]);
  const indexes = virtualTextIndexes(offsets, 39556, 500, 2);
  assert.equal(indexes[0], 2);
  assert.equal(indexes.at(-1), 2001);
  assert.ok(indexes.length < 45);
  assert.equal(new Set(indexes).size, indexes.length);
  const collapsed = textRowOffsets(textSearchRows(matches, new Set(['a', 'b'])));
  assert.deepEqual(collapsed, [0, 28, 56]);
  assert.deepEqual(virtualTextIndexes([0], 0, 600, -1), []);
});

test('大目录只排序预览所需的文件，同时保留全量计数和展开焦点', () => {
  const names = Array.from({ length: 4000 }, (_, i) =>
    i % 2 ? 'docs/目标/工作-' + i + '.ts' : 'src/目标-' + i + '.ts',
  ).reverse();
  const match = prepareNameResults([...names, 'a/目标.ts', 'src/目标-20.ts']);
  const all = match('目标');
  assert.equal(all.total, 4001);
  assert.equal(all.paths[0], 'a/目标.ts');
  for (const limit of [0, 1, 6, 17])
    assert.deepEqual(match('目标', limit), { paths: all.paths.slice(0, limit), total: all.total });
  assert.deepEqual(match('TS\u3000DOCS 目标 1', 6).paths, match('ts docs 目标 1').paths.slice(0, 6));
  assert.deepEqual(match('  ', 6), { paths: [], total: 0 });
});

test('分解字符的直接匹配和组合匹配都能映射回可见名称', () => {
  const name = 'Cafe\u0301-İ.ts';
  const match = prepareSearchNames([name]);
  for (const query of ['café', 'cafe', 'cafe\u0301']) {
    assert.deepEqual(match(query), [name]);
    assert.deepEqual(searchNameRanges(name, query), [{ start: 0, end: 5 }]);
  }
});
