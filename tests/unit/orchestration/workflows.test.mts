import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandWorkflow, fromPlan, parseWorkflow, presetWorkflow, presets } from '../../../src/chat/features/orchestration/lib/workflows.ts';
import type { OrchestrationRequest } from '../../../src/mygo.ts';
import { defaultTask } from '../../../src/chat/features/orchestration/lib/orchestration.ts';
test('六种工作流参数、版本、依赖和授权隔离', () => {
  assert.equal(presets.length, 6);
  for (const p of presets) {
    const w = presetWorkflow(p, defaultTask('pi'));
    Object.assign(w.tasks[0]!, { allowEdits: true, setupHash: 'bad', workspacePath: '/elsewhere', nativeApproval: true });
    const safe = parseWorkflow(JSON.stringify(w));
    const first = expandWorkflow(safe, { 需求: '$1 {{项目}}' }, '/a');
    assert.match(first.goal, /\$1/);
    assert.equal(first.tasks[0]?.allowEdits, false);
    assert.equal(first.tasks[0]?.setupHash, undefined);
    assert.equal(first.tasks[0]?.nativeApproval, false);
    assert.throws(() => expandWorkflow(w, {}, '/a'));
    assert.throws(() => parseWorkflow(JSON.stringify({ ...w, version: 2 })));
    safe.tasks[0]!.dependsOn.push(0);
    assert.throws(() => parseWorkflow(JSON.stringify(safe)));
    assert.deepEqual(first.tasks[0]?.dependsOn, []);
  }
});
test('工作流重复套用保留单份验收条件，切换并行不保留依赖和失败条件', () => {
  const w = presetWorkflow(presets[0], defaultTask('pi'));
  const plan = expandWorkflow(w, { 需求: '复查' }, '/p') as OrchestrationRequest;
  const next = fromPlan(plan, w.name, w.criteria);
  assert.equal(expandWorkflow(next, {}, '/p').goal, plan.goal);
  plan.tasks[1]!.when = 'failure';
  const parallel = fromPlan({ ...plan, mode: 'parallel' }, '测试', '');
  assert.deepEqual(parallel.tasks[1]!.dependsOn, []);
  assert.equal(parallel.tasks[1]!.when, '');
  plan.tasks[1]!.dependsOn = [];
  assert.throws(() => fromPlan(plan, '测试', ''));
});
