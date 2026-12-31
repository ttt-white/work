import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftBlock, lifePreferences } from '../../../src/chat/features/workspace/lib/worktree-life.ts';
test('工作树保留与提醒解析，嵌套草稿阻止移除，相似目录不冲突', () => {
  assert.deepEqual(lifePreferences({ keep: ['x', 1], days: { a: 7, b: 999 } }), { keep: ['x'], days: { a: 7 } });
  const tree = { path: '/a' } as Parameters<typeof draftBlock>[0];
  assert.ok(draftBlock(tree, [{ path: '/a/sub', kind: 'file' }]));
  assert.equal(draftBlock(tree, [{ path: '/ab', kind: 'file' }]), undefined);
});
