import assert from 'node:assert/strict';
import test from 'node:test';
import { interruptRunningTools } from '../../../src/chat/features/transcript/lib/tool-run-lifecycle.ts';
import type { ToolRun } from '../../../src/chat/types.ts';

test('stop settles only unfinished calls, retaining order, partial output and diffs', () => {
  const run: ToolRun = {
    title: '工具调用',
    lines: [
      { kind: 'read', label: '成功', callId: 'ok', lifecycle: 'completed' },
      { kind: 'read', label: '失败', callId: 'err', lifecycle: 'failed', isError: true },
      { kind: 'read', label: '中止', callId: 'pending', lifecycle: 'running', output: '<partial>' },
      { kind: 'edit', label: '历史' },
    ],
    diffs: [{ path: 'readme.txt', changeKind: 'modified', added: 1, removed: 1 }],
  };
  const stopped = interruptRunningTools(run);
  assert.deepEqual(
    stopped.lines.map((line) => line.lifecycle),
    ['completed', 'failed', 'interrupted', undefined],
  );
  assert.deepEqual(
    stopped.lines.filter((line) => line.isError).map((line) => line.callId),
    ['err'],
  );
  assert.equal(stopped.lines[2]?.callId, 'pending');
  assert.equal(stopped.lines[2]?.output, '<partial>');
  assert.equal(run.lines[2]?.lifecycle, 'running');
  assert.equal(stopped.diffs, run.diffs);
  assert.equal(stopped.lines[0], run.lines[0]);
  assert.equal(interruptRunningTools(stopped), stopped);
});
