import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeSearchIndex,
  firstContent,
  nextSearchResultIndex,
  preserveSearchResultKey,
  searchMessageId,
  searchNames,
  searchResultKey,
  textSearchRows,
  virtualSearchNameIndexes,
  type SearchRow,
} from '../../../src/chat/features/files/lib/search-navigation.ts';

test('search keyboard navigation stops at list boundaries and handles no selection or empty results', () => {
  assert.equal(nextSearchResultIndex(-1, 1, 3), 0);
  assert.equal(nextSearchResultIndex(-1, -1, 3), 2);
  assert.equal(nextSearchResultIndex(2, 1, 3), 2);
  assert.equal(nextSearchResultIndex(0, -1, 3), 0);
  assert.equal(nextSearchResultIndex(0, 1, 0), -1);
});

test('search selection follows a stable result key and clears when that result disappears', () => {
  const rows = [
    { id: 'a', label: 'first' },
    { id: 'b', label: 'second' },
  ];
  const keyOf = (row: (typeof rows)[number]) => row.id;
  assert.equal(preserveSearchResultKey(rows, keyOf, 'b'), 'b');
  assert.equal(preserveSearchResultKey([{ id: 'b', label: 'updated' }], keyOf, 'b'), 'b');
  assert.equal(preserveSearchResultKey(rows, keyOf, 'gone'), null);
  assert.equal(preserveSearchResultKey(rows, keyOf, null), null);
});

test('names match every term, Unicode normalization, deduplication and basename priority', () => {
  assert.deepEqual(searchNames(['x/y.ts', 'test/x-y.ts', 'x/y.ts', 'x.txt', 'x-y.ts'], 'X y'), [
    'x-y.ts',
    'test/x-y.ts',
    'x/y.ts',
  ]);
  assert.deepEqual(searchNames(['src/cafe\u0301.ts', 'other.ts'], 'café'), ['src/cafe\u0301.ts']);
  assert.deepEqual(searchNames(['src/main.ts'], '  '), []);
});

test('same-length name results use natural ordering for numeric tokens', () => {
  assert.deepEqual(searchNames(['needle-10-2.ts', 'needle-2-10.ts'], 'needle'), ['needle-2-10.ts', 'needle-10-2.ts']);
});

test('large name lists render only the viewport window plus any active option', () => {
  const indexes = virtualSearchNameIndexes(6000, 24 * 5950, 600, 5);
  assert.equal(indexes[0], 5);
  assert.equal(indexes[1], 5938);
  assert.equal(indexes.at(-1), 5986);
  assert.ok(indexes.length < 60);
  assert.deepEqual(virtualSearchNameIndexes(3, -24, 100, 1), [0, 1, 2]);
  assert.deepEqual(virtualSearchNameIndexes(5, 2000, 600, 2), [2]);
  assert.deepEqual(virtualSearchNameIndexes(0, 0, 0, -1), []);
});

test('keyboard tracks the exact same-line match across asynchronous inserts, skips hidden rows and respects scan intent', () => {
  const hits = [2, 10].map((column) => ({
    kind: 'content',
    path: 'a.md',
    line: 32,
    column,
    preview: ' xx text xx',
    previewStart: column - 1,
    previewLength: 2,
  }));
  const rows: SearchRow[] = [{ kind: 'name', path: 'a.md' }, ...textSearchRows(hits, new Set())];
  const last = searchResultKey(rows[3]!);
  assert.notEqual(last, searchResultKey(rows[2]!));
  assert.equal(activeSearchIndex(rows, null, false), 0);
  assert.equal(activeSearchIndex(rows, firstContent, false), 1);
  assert.equal(activeSearchIndex([{ kind: 'name', path: '0.md' }, ...rows], last, false), 4);
  const collapsed = textSearchRows(hits, new Set(['a.md']));
  assert.deepEqual(collapsed, [{ kind: 'file', path: 'a.md', count: 2, collapsed: true }]);
  assert.equal(activeSearchIndex(collapsed, last, false), 0);
  assert.equal(activeSearchIndex([{ kind: 'scan' }], null, true), -1);
  assert.equal(activeSearchIndex([{ kind: 'scan' }], null, false), 0);
});

test('a session preview has no implicit message zero; only a real indexed hit can fall back to position', () => {
  const match = {
    id: 'pi:history',
    agent: 'pi',
    title: 'notes',
    role: 'user',
    preview: '',
    messageId: '',
    message: 0,
    updatedAt: 0,
  };
  assert.equal(searchMessageId(match), null);
  assert.equal(searchMessageId({ ...match, message: 9 }), 'pi:history:8');
  assert.equal(searchMessageId({ ...match, message: 9, messageId: 'msg-8' }), 'pi:history:msg-8');
});
