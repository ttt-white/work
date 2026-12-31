import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { rankMentionFiles, withFolderPaths } from '../../../src/chat/features/composer/lib/mention-files.ts';

function rankingFiles(): string[] {
  const files = Array.from({ length: 320 }, (_, index) => {
    const i = (index * 37) % 320;
    return [
      'src/features/Feature' + i + 'Input.tsx',
      'src/features/feature-' + i + '-input.tsx',
      'src/features/feature_' + i + '_input.test.ts',
      'packages/package-' + i + '/src/FeatureInput.tsx',
    ][i % 4]!;
  });
  files.push(
    'src/功能/功能查询.tsx',
    'src/café/entrée.ts',
    'src/cafe\u0301/entre\u0301e.ts',
    'src/Σigma.ts',
    'src/.feature-input.ts',
    'src/feature-input.ts',
    'src/feature-input.ts',
    'C:\\src\\FeatureInput.tsx',
  );
  return files;
}

test('bounded mention selection preserves the previous full-sort results and lazy CamelCase indexing', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../fixtures/mention-file-ranking.json', import.meta.url), 'utf8')) as {
    cases: { query: string; history: string[]; expected: string[] }[];
  };
  for (const cases of [fixture.cases, fixture.cases.toReversed()]) {
    const files = rankingFiles();
    for (const { query, history, expected } of cases) {
      assert.deepEqual(rankMentionFiles(query, files, history), expected, JSON.stringify({ query, history }));
    }
  }
});

test('the bounded window matches a full numeric, Unicode and duplicate tie sort', () => {
  const collator = new Intl.Collator('en', { numeric: true });
  const paths = Array.from({ length: 230 }, (_, index) => 'src/File' + ((index * 37) % 230) + '.tsx');
  paths.push('src/é.ts', 'src/e\u0301.ts', 'src/Σ.ts', 'src/σ.ts', 'src/File2.tsx', 'src/File2.tsx');
  const expected = paths
    .map((path, inputIndex) => ({ path, inputIndex }))
    .sort(
      (a, b) =>
        collator.compare(a.path, b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.inputIndex - b.inputIndex,
    )
    .slice(0, 20)
    .map(({ path }) => path);
  assert.deepEqual(rankMentionFiles('', paths, []), expected);
  assert.deepEqual(rankMentionFiles('src', paths, []), expected);
});

test('listing replacement invalidates prepared candidates and keeps recent files first', () => {
  const original = ['src/FeatureInput.tsx', 'src/FeatureOutput.tsx'];
  const replacement = ['src/FeatureAdded.tsx', 'src/FeatureOutput.tsx'];
  assert.deepEqual(rankMentionFiles('feature', original, []), original);
  assert.deepEqual(rankMentionFiles('feature-input', original, []), [original[0]]);
  assert.deepEqual(rankMentionFiles('feature', replacement, [original[0]!, replacement[1]!]), [replacement[1], replacement[0]]);
  assert.deepEqual(rankMentionFiles('feature-input', replacement, [original[0]!]), []);
  assert.deepEqual(rankMentionFiles('feature-input', original, []), [original[0]]);
});

test('normalization keeps CamelCase matches identical before and after cache warmup', () => {
  const path = 'src/foo\u212Abar.ts';
  const files = [path];
  assert.deepEqual(rankMentionFiles('foo-kbar', [path], []), [path]);
  assert.deepEqual(rankMentionFiles('foo', files, []), [path]);
  assert.deepEqual(rankMentionFiles('foo-kbar', files, []), [path]);
  assert.deepEqual(rankMentionFiles('foo_kbar', files, []), [path]);
});

test('recent paths prefer exact names, then the first NFC equivalent, across listing and history changes', () => {
  const decomposed = 'src/cafe\u0301/entre\u0301e.ts';
  const composed = 'src/café/entrée.ts';
  const mixed = 'src/cafe\u0301/entrée.ts';
  const other = 'src/a.ts';
  const files = [decomposed, composed, other];
  const history = ['已删除/页面.ts', composed, other, mixed, decomposed];
  assert.deepEqual(rankMentionFiles('', files, history), [composed, other, decomposed]);
  assert.deepEqual(rankMentionFiles('src', files, history), [composed, other, decomposed]);
  assert.deepEqual(rankMentionFiles('src', files, [mixed, other]), [decomposed, other, composed]);
  assert.deepEqual(rankMentionFiles('src', [mixed, other], history), [mixed, other]);
});

test('folder candidates keep the result cap and oversized queries stay empty', () => {
  const files = Array.from({ length: 80 }, (_, index) => 'src/feature' + index + '/File.tsx');
  const candidates = withFolderPaths(files);
  assert.equal(withFolderPaths(files), candidates);
  assert.ok(rankMentionFiles('feature2/', candidates, []).includes('src/feature2/'));
  assert.equal(rankMentionFiles('', candidates, []).length, 20);
  assert.deepEqual(rankMentionFiles('a'.repeat(2049), candidates, []), []);
  assert.deepEqual(rankMentionFiles('查'.repeat(683), candidates, []), []);
});
