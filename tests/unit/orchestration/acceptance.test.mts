import test from 'node:test';
import assert from 'node:assert/strict';
import type { AcceptanceRecord, OrchestrationRun } from '../../../src/mygo.ts';
import { acceptanceReport, changeSummary } from '../../../src/chat/features/orchestration/lib/acceptance.ts';

test('交付报告标注过期状态和已有修改，PR 草稿不附命令输出和内部编号', () => {
  const run = {
    id: 'private-id',
    config: { goal: '变更', tasks: [{ agent: 'pi', prompt: '核对' }] },
    workers: [{ dispatchId: 'd0', output: '完成' }],
  } as OrchestrationRun;
  const record = {
    status: 'stale',
    head: 'abc',
    branch: 'main',
    files: [{ path: 'user', added: 2, removed: 1, existing: true }],
    attempts: [{ checks: [{ command: 'test', exitCode: 9, stdout: 'private-log' }] }],
  } as AcceptanceRecord;
  assert.equal(changeSummary(record), '1 个文件 · +2 / -1');
  const pr = acceptanceReport(run, 0, record, true);
  assert.match(pr, /旧版本/);
  assert.match(pr, /已有修改/);
  assert.match(pr, /退出码 9/);
  assert.doesNotMatch(pr, /private/);
  assert.match(acceptanceReport(run, 0, record, false), /private-id/);
});
