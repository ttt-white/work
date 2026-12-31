import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENT_ORDER } from '../../../src/chat/data.ts';
import {
  agentCommandPreview,
  agentSurface,
  launchAgents,
  newAgentSelection,
  readAgentPreferences,
  terminalAgentArgs,
} from '../../../src/chat/features/agents/lib/agent-preferences.ts';
import type { AgentCLI, Model } from '../../../src/mygo.ts';

function cli(agent: string, path: string): AgentCLI {
  return {
    agent,
    path,
    installMethod: '',
    version: '',
    latest: '',
    updateAvailable: false,
    updateCommand: '',
    updateTarget: '',
    manual: false,
    problem: '',
  };
}

test('未安装、禁用和已隐藏的智能体不进入启动列表，已安装但未登录时可以打开 CLI', () => {
  const prefs = readAgentPreferences({
    surface: 'terminal',
    permission: 'ask',
    overrides: { pi: { enabled: false }, codex: { surface: 'chat' } },
  });
  const rows = [
    cli('pi', '/bin/pi'),
    cli('claude', '/bin/claude'),
    cli('codex', '/bin/codex'),
    cli('antigravity', ''),
    cli('cursor', '/bin/cursor'),
  ];
  assert.deepEqual(launchAgents(prefs, ['pi', 'cursor', 'antigravity'], rows), ['claude']);
  assert.deepEqual(launchAgents(prefs, ['pi', 'cursor', 'codex'], rows), ['claude', 'codex']);
  assert.equal(agentSurface(prefs, 'codex'), 'chat');
  assert.equal(agentSurface(prefs, 'claude'), 'terminal');
  assert.equal(prefs.overrides.cursor.enabled, false);
  assert.equal(prefs.overrides.opencode.enabled, true);
});

test('单独指定的模型优先于最近模型，失效时使用已发现的默认模型', () => {
  const models: Model[] = ['standard', 'alternate'].map((value, i) => ({
    agent: 'claude',
    value,
    label: value,
    default: i === 0,
    efforts: ['high'],
    defaultEffort: 'high',
    fast: false,
    contextWindow: 8192,
  }));
  const prefs = readAgentPreferences({ overrides: { claude: { model: 'alternate' } } });
  const choice = newAgentSelection(prefs, 'claude', models, { model: 'standard' });
  assert.equal(choice.model, 'alternate');
  assert.equal(newAgentSelection(prefs, 'claude', models.slice(0, 1), choice).model, 'standard');
  assert.equal(newAgentSelection(prefs, 'claude', [], choice).model, '');
});

test('终端命令显示真实可执行文件，独立权限和参数优先，换行参数丢弃', () => {
  const prefs = readAgentPreferences({
    permission: 'auto',
    overrides: { claude: { args: '--verbose', permission: 'accept-edits' }, pi: { args: '--foo\nother' } },
  });
  assert.equal(agentCommandPreview(prefs, 'antigravity'), 'agy --mode auto');
  assert.equal(terminalAgentArgs(prefs, 'codex'), '--approve-for-me');
  assert.equal(agentCommandPreview(prefs, 'claude'), 'claude --verbose --permission-mode acceptEdits');
  assert.equal(agentCommandPreview(prefs, 'pi'), 'pi');
  const disabled = readAgentPreferences({ overrides: Object.fromEntries(AGENT_ORDER.map((id) => [id, { enabled: false }])) });
  assert.deepEqual(launchAgents(disabled, AGENT_ORDER, []), ['pi']);
});

test('CLI 专用智能体强制终端，真实会话模型在首次发现前保留用户选择', () => {
  const prefs = readAgentPreferences({ surface: 'chat', overrides: { hermes: { model: 'my-provider/model' } } });
  for (const id of ['qoder', 'mcode', 'zcode', 'stepcode', 'openclaw'] as const)
    assert.equal(agentSurface(prefs, id), 'terminal');
  assert.deepEqual(launchAgents(prefs, [], [cli('mcode', '/bin/mcode'), cli('stepcode', '/bin/step')]), ['mcode', 'stepcode']);
  assert.equal(newAgentSelection(prefs, 'hermes', []).model, 'my-provider/model');
  assert.equal(agentCommandPreview(prefs, 'dsh'), 'dsh --profile web');
  assert.equal(agentCommandPreview(prefs, 'hermes'), 'hermes --tui');
  assert.equal(agentCommandPreview(prefs, 'openclaw'), 'openclaw tui');
});
