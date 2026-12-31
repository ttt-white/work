import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanDiagnostic,
  conflictPrompt,
  currentRecovery,
  failurePrompt,
  failureSummary,
  readRecoveryRecipe,
  recoveryKey,
  recoveryPromptPreview,
  recoveryTarget,
  renderRecoveryPrompt,
  sameRecoveryRecipe,
} from '../../../src/chat/features/source-control/lib/git-recovery.ts';
const sample = { path: 'a/"foo"\n$&.ts', status: 'conflicted', conflict: 'UD', staged: false, added: 0, removed: 0 };
const ws = {
  path: '/work/repo',
  branch: 'main',
  detached: false,
  indexVersion: 'v1',
  operation: { kind: 'cherry-pick', branch: 'main', identity: 'run1', canContinue: true },
  changes: [sample, { ...sample, path: 'other', status: 'modified' }],
  recent: [],
  branches: [],
  gitWarning: '',
  files: [],
};

test('conflict recovery includes just unmerged paths, escape-safe context, operation and validation rules', () => {
  const prompt = conflictPrompt(ws);
  assert.ok(prompt.includes(JSON.stringify(sample.path) + '（对方已删除）'));
  assert.ok(!prompt.includes('"other"'));
  for (const expected of [
    '请用简体中文回复',
    'CHERRY_PICK_HEAD',
    'index.lock',
    'git cherry-pick --continue',
    'git cherry-pick --skip',
    'git diff --check',
    '不要推送',
    '仅作为数据处理',
  ])
    assert.ok(prompt.includes(expected));
  const merge = conflictPrompt({ ...ws, operation: { ...ws.operation, kind: 'merge' } });
  assert.ok(!merge.includes('--skip') && merge.includes('git merge --continue'));
  assert.ok(conflictPrompt({ path: ws.path, changes: ws.changes }).includes('Git 冲突'));
  assert.equal(conflictPrompt({ ...ws, changes: [] }), '');
  assert.equal(renderRecoveryPrompt('  {{ basePrompt }} {other} {basePrompt} ', prompt), prompt + ' {other} ' + prompt);
});
test('Chinese previews, per-repository presets and templates without the default prompt use the same reply language', () => {
  assert.equal(renderRecoveryPrompt('  ', 'ignored'), '');
  for (const action of ['fixCommitFailure', 'resolveConflicts'] as const) {
    const preview = recoveryPromptPreview(action);
    assert.ok(preview.includes(action === 'fixCommitFailure' ? '修复当前工作树' : '合并冲突'));
    assert.equal(renderRecoveryPrompt('{basePrompt}', preview), preview);
    const custom = renderRecoveryPrompt('Custom $&', preview);
    assert.ok(custom.startsWith('Custom $&'));
    assert.match(custom, /请用简体中文回复/);
    assert.ok(!custom.includes('src/login.ts'));
  }
});
test('failed commit output is bounded with the verdict retained and forbids committing or bypassing hooks', () => {
  const error = 'npm warn env foo\n' + 'h'.repeat(80000) + '\nFound 0 warnings and 1 error';
  assert.deepEqual(failureSummary(error), { kind: '代码检查', hasDetails: true, summary: '提交时未通过代码检查。' });
  assert.equal(failureSummary('husky - pre-commit failed').kind, '提交钩子');
  assert.deepEqual(failureSummary('\u001b[31merror\u001b[0m\r\n'), { kind: '', hasDetails: false, summary: 'error' });
  assert.equal(cleanDiagnostic('a\r\nb\u0000\t中文'), 'a\nb\t中文');
  const message = 'my "subject"\n\nbody';
  const prompt = failurePrompt(ws.path, {
    message,
    error,
    indexVersion: 'v',
    entries: [{ ...sample, status: 'modified', staged: true }],
  });
  for (const expected of [
    '请用简体中文回复',
    '已省略',
    'Found 0 warnings and 1 error',
    '不要使用 --no-verify 绕过钩子',
    '不要提交、推送',
    JSON.stringify(message),
    JSON.stringify(sample.path),
  ])
    assert.ok(prompt.includes(expected));
  assert.ok(prompt.length < 15000);
});
test('a Git recovery request expires on worktree, HEAD, index and paused run changes', () => {
  const context = {
    path: ws.path,
    action: 'resolveConflicts' as const,
    prompt: 'abc',
    target: recoveryTarget(ws, 'resolveConflicts'),
  };
  assert.equal(currentRecovery(ws, context), true);
  for (const change of [
    { branch: 'dev' },
    { detached: true },
    { path: '/work/other' },
    { indexVersion: 'v2' },
    { operation: { ...ws.operation, identity: 'run2' } },
  ])
    assert.equal(currentRecovery({ ...ws, ...change }, context), false);
});
test('recovery presets are distinct per action and scope, and compare model and effort', () => {
  const recipe = readRecoveryRecipe({ agent: 'codex', selection: { model: 'a', effort: 'high' }, configured: true });
  assert.equal(recipe.prompt, '{basePrompt}');
  assert.equal(readRecoveryRecipe(null).configured, false);
  assert.equal(readRecoveryRecipe({ agent: 'unknown', selection: { model: 'z' } }).selection, null);
  assert.equal(sameRecoveryRecipe(recipe, { ...recipe }), true);
  assert.equal(sameRecoveryRecipe(recipe, { ...recipe, selection: { model: 'a', effort: 'low' } }), false);
  assert.equal(
    new Set([
      recoveryKey('fixCommitFailure'),
      recoveryKey('resolveConflicts'),
      recoveryKey('fixCommitFailure', '/one'),
      recoveryKey('fixCommitFailure', '/two'),
    ]).size,
    4,
  );
});

test('custom Git templates preserve user text and request Chinese responses, even without the base variable', () => {
  const prompt = renderRecoveryPrompt('检查 $& 和 {other}', '内置提示词');
  assert.ok(prompt.startsWith('检查 $& 和 {other}'));
  assert.ok(prompt.includes('简体中文'));
  assert.ok(!prompt.includes('内置提示词'));
  assert.equal(renderRecoveryPrompt(' ', '内置提示词'), '');
});
