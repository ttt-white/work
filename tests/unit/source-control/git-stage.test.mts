import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FileChange } from '../../../src/mygo.ts';
import { checkedCommitVersion, stageEntries } from '../../../src/chat/features/source-control/lib/git-stage.ts';

const changes = [
  { path: 'a', status: 'modified', staged: false, reviewVersion: 'disk' },
  { path: 'a', status: 'modified', staged: true, reviewVersion: 'index' },
  { path: 'conflict', status: 'conflicted', staged: false, conflict: 'UU' },
] as FileChange[];

test('stage and unstage use only the versions displayed for the corresponding side of a file', () => {
  assert.deepEqual(stageEntries(changes, true), [{ path: 'a', reviewVersion: 'disk' }]);
  assert.deepEqual(stageEntries(changes, false), [{ path: 'a', reviewVersion: 'index' }]);
  assert.equal(checkedCommitVersion(changes, 'v2'), 'v2');
});

test('a legacy host without reviewed writes cannot silently stage or commit', () => {
  const legacy = changes.map((row) => ({ ...row, reviewVersion: '' }));
  assert.throws(() => stageEntries(legacy, true), /更新电脑端/);
  assert.throws(() => checkedCommitVersion(legacy, 'v1'), /更新电脑端/);
  assert.throws(() => checkedCommitVersion(changes, ''), /核对/);
});
