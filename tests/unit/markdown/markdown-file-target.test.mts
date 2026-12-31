import assert from 'node:assert/strict';
import test from 'node:test';
import { markdownFileTarget } from '../../../src/chat/features/markdown/lib/markdown-file-target.ts';

const location = { line: 42, column: 5 };

test('Markdown source links pass a clean file path and a separate line/column', () => {
  for (const href of [
    'src/app.ts:42:5',
    'app.ts:42:5',
    'app.ts#L42C5-L50C2',
    '/repo/app.ts:30:2#L42C5',
    'file:///repo/app.ts#L42C5',
    'file://localhost/repo/app.ts:42:5',
    'C:/repo/app.ts:42:5',
  ]) {
    const path = href.startsWith('src/')
      ? 'src/app.ts'
      : href.includes('/repo/')
        ? `${href.startsWith('C:') ? 'C:' : ''}/repo/app.ts`
        : 'app.ts';
    assert.deepEqual(markdownFileTarget(href), { path, location }, href);
  }
  assert.deepEqual(markdownFileTarget('Makefile:42'), { path: 'Makefile', location: { line: 42, column: 1 } });
  assert.deepEqual(markdownFileTarget('src/app.ts#L42'), { path: 'src/app.ts', location: { line: 42, column: 1 } });
  assert.deepEqual(markdownFileTarget('src/app.ts:42:0'), { path: 'src/app.ts', location: { line: 42, column: 1 } });
  assert.deepEqual(markdownFileTarget('src/app.ts:999999999999999999999'), { path: 'src/app.ts' });
});

test('File link path decoding preserves escaped filename characters and rejects other hosts or schemes', () => {
  assert.deepEqual(markdownFileTarget('./my%20file%23notes%3A13.txt'), { path: './my file#notes:13.txt' });
  assert.deepEqual(markdownFileTarget('./odd%3A13'), { path: './odd:13' });
  assert.deepEqual(markdownFileTarget('images/example.png'), { path: 'images/example.png' });
  for (const href of [
    '#L42',
    '',
    '//host/path.ts#L42',
    '%2F%2Fhost/path.ts',
    'https://example.com/app.ts#L42',
    'https://example.com:123',
    'mailto:123',
    'javascript:42',
    'file://host/app.ts#L42',
    'file:app.ts',
    'file:///app.ts?key=value#L42',
    './%00.txt',
    './bad%zz.ts',
  ]) {
    assert.equal(markdownFileTarget(href), undefined, href);
  }
});
