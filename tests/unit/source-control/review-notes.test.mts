import test from 'node:test';
import assert from 'node:assert/strict';
import type { FileChange, GitComparison } from '../../../src/mygo.ts';
import {
  readReviewNotes,
  markdownNotesPrompt,
  markdownExcerpt,
  formatReviewNotes,
  commentRange,
  removeDelivered,
  noteBodyState,
  notesByFile,
  patchRevealSize,
  reviewNotesKey,
  reviewNotesPrompt,
  noteDestination,
  type ReviewNote,
} from '../../../src/chat/features/source-control/lib/review-notes.ts';

const sample: ReviewNote = {
  id: 'first',
  filePath: 'src/一.txt',
  source: 'diff',
  body: 'body\\"\nword',
  lineNumber: 4,
  createdAt: 1,
};
const md: ReviewNote = {
  ...sample,
  id: 'second',
  source: 'markdown',
  filePath: 'notes.md',
  body: 'explain this',
  selectedText: 'heading\r\nline 2',
  startLine: 2,
};
test('localized notes preserve the file, source, location and escaped quotes', () => {
  assert.equal(
    formatReviewNotes([sample, md]),
    [
      '文件：src/一.txt',
      '第 4 行',
      String.raw`用户备注："body\\\"\nword"`,
      '',
      '文件：notes.md',
      '来源：Markdown',
      '第 2-4 行',
      '摘录：',
      '> heading',
      '> line 2',
      '用户备注："explain this"',
    ].join('\n'),
  );
});
test('only delivery adds Chinese reply instructions and preserves literal user comments', () => {
  assert.equal(reviewNotesPrompt([]), '');
  for (const body of [undefined, 'a']) {
    const text = reviewNotesPrompt([md], body);
    assert.ok(text.includes('用户备注："explain this"'));
    assert.match(text, /请用简体中文回复/);
    assert.ok(!formatReviewNotes([md]).includes('请用简体中文回复'));
  }
});
test('worktree identities, corrupt or duplicate records, invalid paths and ranges', () => {
  assert.notEqual(reviewNotesKey('root'), reviewNotesKey('sibling'));
  assert.deepEqual(
    readReviewNotes([
      null,
      [],
      { ...sample, filePath: '../sibling' },
      { ...sample, filePath: '/private' },
      { ...sample, lineNumber: 0 },
      { ...sample, startLine: 4 },
      { ...sample, source: 'other' },
      sample,
      { ...sample, body: 'same id' },
      md,
    ]),
    [sample, md],
  );
  const early = { ...sample, lineNumber: 1, id: 'early' };
  const ordered = [sample, md, early];
  assert.deepEqual(notesByFile(ordered).get(sample.filePath), [early, sample]);
  assert.deepEqual(ordered, [sample, md, early]);
});
test('late success and bulk clear leave newer notes, including edits to the same id, intact', () => {
  const edit = { ...sample, updatedAt: 3, body: 'new' };
  const added = { ...md, id: 'third' };
  assert.deepEqual(removeDelivered([edit, md, added], [sample, md]), [edit, added]);
  assert.deepEqual(removeDelivered([sample, md], [sample]), [md]);
});
test('a range stops at a hunk gap, both forward and backwards', () => {
  const lines = new Set([1, 2, 3, 7, 8]);
  assert.deepEqual(commentRange(1, 8, lines), { startLine: 1, lineNumber: 3 });
  assert.deepEqual(commentRange(8, 1, lines), { startLine: 7, lineNumber: 8 });
  assert.deepEqual(commentRange(2, 2, lines), { lineNumber: 2 });
  assert.equal(commentRange(6, 8, lines), null);
  const patch = '@@ -1,1 +1,1101 @@\n-removed\n' + '+abc\n'.repeat(1101) + '@@ -55 +1240 @@\n context';
  assert.equal(patchRevealSize(patch, 998), 1000);
  assert.equal(patchRevealSize(patch, 999), 2000);
  assert.equal(patchRevealSize(patch, 1201), 0);
  assert.equal(patchRevealSize(patch, 1240), 2000);
});
test('prefer unstaged then staged then branch, Markdown opens its source', () => {
  const path = sample.filePath;
  const staged = { path, staged: true } as FileChange,
    work = { path, staged: false } as FileChange;
  const comparison = { base: 'main', entries: [{ path, oldPath: 'before.txt' }] } as GitComparison;
  assert.deepEqual(noteDestination(sample, [staged, work], comparison), { kind: 'file', path, staged: false });
  assert.deepEqual(noteDestination(sample, [staged], comparison), { kind: 'file', path, staged: true });
  assert.deepEqual(noteDestination(sample, [], comparison), { kind: 'branch', base: 'main', path, oldPath: 'before.txt' });
  assert.equal(noteDestination(sample, [], null), null);
  assert.equal(noteDestination({ ...md, filePath: path }, [work], comparison), null);
});
test('scan leading whitespace in UTF-8 bytes and allow long nonblank comments', () => {
  assert.equal(noteBodyState(' \n\u3000'), 'empty');
  assert.equal(noteBodyState(' '.repeat(65535) + 'x'), 'ready');
  assert.equal(noteBodyState('\u3000'.repeat(21845) + '你'), 'too-long');
  assert.equal(noteBodyState('你'.repeat(32768)), 'ready');
});

test('Markdown delivery groups by file, orders ranges and limits unselected excerpts to the outer eight lines', () => {
  const content = Array.from({ length: 12 }, (_, i) => 'n' + (i + 1)).join('\r\n');
  assert.equal(markdownExcerpt(content, { startLine: 1, lineNumber: 12 }), 'n1\nn2\nn3\nn4\n...\nn9\nn10\nn11\nn12');
  const top: ReviewNote = { id: 'top', filePath: md.filePath, source: 'markdown', createdAt: 2, body: 'heading', lineNumber: 1 };
  assert.equal(
    markdownNotesPrompt([md, top], content),
    [
      '文件：notes.md',
      '来源：Markdown',
      '',
      '第 1 行',
      '摘录：',
      '> n1',
      '用户备注："heading"',
      '',
      '第 2-4 行',
      '摘录：',
      '> heading',
      '> line 2',
      '用户备注："explain this"',
    ].join('\n'),
  );
});
