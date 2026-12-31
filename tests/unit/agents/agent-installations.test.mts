import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_SPECS } from '../../../src/chat/agent-registry.ts';
import { installMethods, installationFor, preferredInstallMethod } from '../../../src/chat/features/agents/lib/agent-installations.ts';

test('all enabled agents have CLI installation documentation; Desktop is excluded', () => {
  for (const { id } of AGENT_SPECS) assert.match(installationFor(id)?.docs ?? '', /^https:\/\//);
  assert.equal(installationFor('workbuddy' as never), undefined);
});
test('macOS prefers available Homebrew channels and Windows offers platform-correct commands', () => {
  for (const id of ['pi', 'claude', 'codex', 'gemini', 'kimi', 'copilot', 'omp', 'grokbuild', 'codebuddy', 'opencode'] as const)
    assert.equal(preferredInstallMethod(id, 'darwin')?.id, 'brew', id);
  for (const { id } of AGENT_SPECS) {
    for (const method of installMethods(id, 'windows')) {
      assert.doesNotMatch(method.command, /brew |\| bash|\| sh/);
      if (method.id === 'script-windows') assert.match(method.command, /^curl\.exe .*Invoke-Expression$/);
    }
  }
  assert.equal(preferredInstallMethod('claude', 'windows')?.id, 'script-windows');
  assert.ok(installMethods('claude', 'windows').some((m) => m.id === 'npm'));
  assert.equal(preferredInstallMethod('hermes', 'windows')?.id, 'script-windows');
});
test('saved choices survive while invalid or cross-platform choices fall back', () => {
  assert.equal(preferredInstallMethod('codex', 'darwin', 'npm')?.id, 'npm');
  assert.equal(preferredInstallMethod('codex', 'windows', 'brew')?.id, 'script-windows');
  assert.equal(preferredInstallMethod('gemini', 'darwin', '', 'npm')?.id, 'npm');
  assert.equal(preferredInstallMethod('zcode', 'darwin'), undefined);
});
