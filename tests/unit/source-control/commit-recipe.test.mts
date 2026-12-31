import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendCommitVariable,
  commitAgents,
  defaultSaveTarget,
  readCommitRecipe,
  readCommitSettings,
  readRepositoryAI,
  resolveCommitSettings,
  resolveCommitRecipe,
  sameCommitRecipe,
} from '../../../src/chat/features/source-control/lib/commit-recipe.ts';

const empty = readCommitRecipe(null);
test('The first run preselects the preferred available agent without saving a preset', () => {
  const settings = readCommitSettings(undefined);
  const { current, configured } = resolveCommitRecipe(settings.recipe, empty, 'pi', commitAgents);
  assert.deepEqual(commitAgents, ['claude', 'codex', 'pi']);
  assert.deepEqual(current, { agent: 'pi', agentArgs: '', prompt: '{basePrompt}' });
  assert.equal(configured, false);
  assert.equal(sameCommitRecipe(settings.recipe, current), false);
  assert.equal(defaultSaveTarget, 'global');
  assert.equal(resolveCommitRecipe(empty, empty, 'codex', commitAgents).current.agent, 'codex');
  assert.equal(resolveCommitRecipe(empty, empty, 'pi', ['codex']).current.agent, 'codex');
  assert.equal(resolveCommitRecipe(empty, empty, 'pi', []).configured, false);
  assert.equal(settings.enabled, true);
});

test('Saved repository settings override global preferences without modifying them', () => {
  const global = readCommitRecipe({ agent: 'claude', agentArgs: '--model sonnet', prompt: '{basePrompt} {branch}' });
  const local = readCommitRecipe({ agent: 'pi', agentArgs: '--thinking medium' });
  assert.deepEqual(resolveCommitRecipe(global, local, 'codex', commitAgents), { current: local, configured: true });
  assert.deepEqual(resolveCommitRecipe(global, empty, 'codex', commitAgents), { current: global, configured: true });
  assert.equal(sameCommitRecipe(global, { ...global, agentArgs: '  --model sonnet  ' }), true);
  assert.equal(resolveCommitRecipe(global, local, 'codex', ['codex']).configured, false);
  assert.equal(resolveCommitRecipe({ ...global, prompt: ' ' }, empty, 'claude', commitAgents).configured, false);
  assert.equal(readCommitSettings({ enabled: false, recipe: global }).enabled, false);
});

test('Existing model and effort fields migrate together and never override explicit CLI text', () => {
  assert.deepEqual(readCommitRecipe({ agent: 'codex', model: 'gpt-5.5', effort: 'high' }), {
    agent: 'codex',
    agentArgs: '--model gpt-5.5 -c model_reasoning_effort=high',
    prompt: '{basePrompt}',
  });
  assert.equal(
    readCommitRecipe({ agent: 'pi', model: 'provider/test abc', effort: 'medium' }).agentArgs,
    "--model 'provider/test abc' --thinking medium",
  );
  assert.equal(readCommitRecipe({ agent: 'claude', model: 'default', effort: 'high' }).agentArgs, '--effort high');
  assert.equal(readCommitRecipe({ agent: 'codex', model: 'old', agentArgs: '' }).agentArgs, '');
  assert.deepEqual(readCommitRecipe({ agent: 'random', model: 3, effort: 4 }), empty);
});

test('Variable buttons append on the current line and keep intentional newlines', () => {
  assert.equal(appendCommitVariable('', 'basePrompt'), '{basePrompt}');
  assert.equal(appendCommitVariable('{basePrompt}', 'branch'), '{basePrompt} {branch}');
  assert.equal(appendCommitVariable('Issue\n', 'linkedIssue'), 'Issue\n{linkedIssue}');
});

test('An explicit default tracks the current agent without reopening setup. Visibility is independent of the recipe', () => {
  const empty = readRepositoryAI(null);
  const resolve = (prefs: unknown, repo: unknown = empty, preferred = 'pi') =>
    resolveCommitSettings(readCommitSettings(prefs), readRepositoryAI(repo), preferred, commitAgents);
  assert.equal(resolve(null).configured, false);
  assert.equal(resolve({ enabled: true }).configured, false);
  assert.equal(resolve({ followDefault: true }).configured, true);
  assert.equal(resolve({ followDefault: true }, empty, 'claude').current.agent, 'claude');
  assert.equal(resolve({ recipe: { agentArgs: '--help' } }).configured, true);
  assert.equal(resolve({ recipe: { prompt: 'write {branch}' } }).configured, true);
  const prefs = { enabled: false, recipe: { agent: 'codex', prompt: 'global' } };
  assert.deepEqual(resolve(prefs, { enabled: true }), {
    configured: true,
    enabled: true,
    current: { agent: 'codex', agentArgs: '', prompt: 'global' },
  });
  assert.deepEqual(resolve(prefs, { agent: 'pi', agentArgs: '--thinking high' }), {
    configured: true,
    enabled: false,
    current: { agent: 'pi', agentArgs: '--thinking high', prompt: '{basePrompt}' },
  });
  assert.equal(resolve(prefs, { override: true, agent: '', prompt: 'local' }).current.agent, 'pi');
  assert.equal(resolve(prefs, { override: false, agent: 'pi', enabled: true }).current.agent, 'codex');
});
