import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readBranchSettings,
  normalizeBranchPrefix,
  invalidBranchPrefix,
  pickBranch,
  worktreeBranchOptions,
} from '../../../src/chat/features/workspace/lib/worktree-naming.ts';

test('Git naming uses the username and built-in prompt on a fresh install', () => {
  const initial = readBranchSettings(null);
  assert.deepEqual(initial, {
    branchPrefix: 'git-username',
    branchPrefixCustom: '',
    autoRenameBranchFromWork: true,
    branchNamePrompt: '{basePrompt}',
  });
  assert.deepEqual(readBranchSettings({ branchPrefix: 'unknown', branchNamePrompt: 3 }), initial);
  const saved = {
    branchPrefix: 'none',
    branchPrefixCustom: 'team',
    branchNamePrompt: '{firstPrompt}',
    autoRenameBranchFromWork: false,
  };
  assert.deepEqual(readBranchSettings(saved), saved);
});
test('Feedback mirrors Git prefix validation including platform-specific dots', () => {
  assert.equal(normalizeBranchPrefix(' /a///b/ '), 'a/b');
  assert.equal(normalizeBranchPrefix(' /// '), '');
  for (const name of ['a b', 'bad/.hidden', 'a.lock', '..', '-name', 'head@{1}', '~', '[', 'a\\b', 'a\nb', 'a\u007fb'])
    assert(invalidBranchPrefix(name, false), name);
  assert.equal(invalidBranchPrefix('team./dev', true), true);
  assert.equal(invalidBranchPrefix('team./dev', false), false);
  assert.equal(invalidBranchPrefix('team///修复', true), false);
});
test('An optional name, selected reference and explicit branch override have different creation intents', () => {
  assert.deepEqual(worktreeBranchOptions('', null), {});
  assert.deepEqual(worktreeBranchOptions('otter', null), {});
  assert.deepEqual(worktreeBranchOptions('feat/ui', null), { branchNameOverride: 'feat/ui' });
  const local = pickBranch('refs/heads/origin/topic');
  assert.equal(local.branch, 'origin/topic');
  const remote = pickBranch('refs/remotes/origin/feat/one');
  assert.deepEqual(worktreeBranchOptions('other', remote), { branchNameOverride: 'feat/one', reuseBranch: true });
  assert.deepEqual(worktreeBranchOptions('feat/one', { ...remote, reuse: false }), {});
  assert.deepEqual(worktreeBranchOptions('feat/one', { ...remote, reuse: false, override: '  fresh/topic  ' }), {
    branchNameOverride: 'fresh/topic',
  });
});
