import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENT_ORDER, PERMISSION_LABELS, agentDefinition, chatPermissionMode, perAgent } from '../../../src/chat/data.ts';
import { agentPermission, readAgentPreferences, terminalAgentArgs } from '../../../src/chat/features/agents/lib/agent-preferences.ts';
import { queueBatchBlock, startsWithCommand, turnContent } from '../../../src/chat/features/chat/lib/turn-content.ts';
import type { AgentId, Attachment, ChatMessage, QueuedMessage } from '../../../src/chat/types.ts';

const history: ChatMessage[] = [
  { id: '1', role: 'user', markdown: '历史问题', timestamp: 1 },
  { id: '2', role: 'assistant', markdown: '历史回答', timestamp: 2 },
  { id: '3', role: 'assistant', markdown: '未完成回复', timestamp: 3, streaming: true },
];
const photo: Attachment = { kind: 'image', id: 'photo', name: 'a.png', dataUrl: 'data:image/png;base64,YQ==' };
const file: Attachment = { kind: 'file', id: 'md', name: '说明.md', dataUrl: '', text: '显式附加内容' };
function card(targetAgent: AgentId, markdown: string): QueuedMessage {
  return {
    targetAgent,
    markdown,
    timestamp: 0,
    id: markdown,
    images: [],
    settings: { model: 'demo', effort: 'high', fast: false, plan: true },
  };
}

test('聊天权限按智能体而非模型区分，旧会话里的无效值回退到请求批准', () => {
  const expected = {
    pi: ['full-access'],
    claude: ['ask', 'accept-edits', 'auto', 'full-access'],
    codex: ['ask', 'auto', 'full-access'],
    antigravity: ['ask', 'accept-edits', 'auto', 'full-access'],
    dsh: ['ask', 'full-access'],
    hermes: ['ask', 'accept-edits', 'full-access'],
    gemini: ['ask', 'full-access'],
    opencode: ['ask', 'full-access'],
    kimi: ['ask', 'auto', 'full-access'],
    copilot: ['ask', 'auto', 'full-access'],
    omp: ['ask', 'full-access'],
    grokbuild: ['ask', 'full-access'],
    codebuddy: ['ask', 'accept-edits', 'auto', 'full-access'],
    qoder: [],
    'qoder-cn': ['ask', 'full-access'],
    mcode: [],
    zcode: [],
    stepcode: [],
    openclaw: [],
    cursor: ['ask', 'full-access'],
  };
  assert.deepEqual(
    AGENT_ORDER,
    Object.keys(expected).filter((id) => id !== 'cursor'),
  );
  const permissions = perAgent((agent) => agentDefinition(agent, [], { model: 'gateway/model' }).permissionModes);
  assert.deepEqual(permissions, expected);
  for (const agent of Object.keys(expected) as AgentId[]) {
    for (const value of [...Object.keys(PERMISSION_LABELS), undefined, 'unknown', false]) {
      const supported = permissions[agent].find((mode) => mode === value);
      assert.equal(chatPermissionMode(agent, value), supported ?? 'ask');
    }
  }
});

test('未设置默认权限时，支持权限设置的智能体使用完全访问，其余 CLI 回退到请求批准', () => {
  const withoutPermissions: AgentId[] = ['qoder', 'mcode', 'zcode', 'stepcode', 'openclaw'];
  for (const value of [undefined, null, {}, { surface: 'terminal', overrides: { claude: { enabled: true } } }]) {
    const prefs = readAgentPreferences(value);
    assert.equal(prefs.permission, 'full-access');
    for (const id of AGENT_ORDER)
      assert.equal(agentPermission(prefs, id), withoutPermissions.includes(id) ? 'ask' : 'full-access', id);
    assert.equal(terminalAgentArgs(prefs, 'claude'), '--dangerously-skip-permissions');
    assert.equal(terminalAgentArgs(prefs, 'codex'), '--dangerously-bypass-approvals-and-sandbox');
    assert.equal(terminalAgentArgs(prefs, 'antigravity'), '--dangerously-skip-permissions');
    assert.equal(terminalAgentArgs(prefs, 'pi'), '');
  }
});

test('保留明确保存的全局和单独权限，无效值不自动获得完全访问', () => {
  const prefs = readAgentPreferences({ overrides: { codex: { permission: 'ask' }, claude: { permission: 'accept-edits' } } });
  assert.equal(agentPermission(prefs, 'codex'), 'ask');
  assert.equal(agentPermission(prefs, 'claude'), 'accept-edits');
  assert.equal(agentPermission(prefs, 'antigravity'), 'full-access');
  assert.equal(terminalAgentArgs(prefs, 'codex'), '-a on-request -s read-only -c approvals_reviewer=user');
  assert.equal(terminalAgentArgs(prefs, 'claude'), '--permission-mode acceptEdits');
  for (const permission of ['ask', 'old-mode', '', null, false, ['full-access'], 'constructor']) {
    const saved = readAgentPreferences({ permission });
    for (const id of AGENT_ORDER) assert.equal(agentPermission(saved, id), 'ask', id);
    assert.equal(terminalAgentArgs(saved, 'claude'), '--permission-mode default');
    assert.equal(
      agentPermission(readAgentPreferences({ overrides: { codex: { permission } } }), 'codex'),
      permission === '' ? 'full-access' : 'ask',
    );
  }
});

test('过期的单独权限不能自动升级到全局完全访问，只有明确跟随默认时才继承', () => {
  const prefs = readAgentPreferences({
    permission: 'full-access',
    overrides: {
      codex: { permission: 'accept-edits' },
      claude: { permission: 'old-mode' },
      antigravity: { permission: '' },
    },
  });
  for (const saved of [prefs, readAgentPreferences(JSON.parse(JSON.stringify(prefs)))]) {
    assert.equal(agentPermission(saved, 'codex'), 'ask');
    assert.equal(agentPermission(saved, 'claude'), 'ask');
    assert.equal(agentPermission(saved, 'antigravity'), 'full-access');
    assert.equal(agentPermission(saved, 'pi'), 'full-access');
  }
  const restricted = readAgentPreferences({ permission: 'ask', overrides: { pi: { permission: 'full-access' } } });
  assert.equal(agentPermission(restricted, 'pi'), 'ask');
});

test('相同智能体、模型和强度，不同审批方式的消息不能合并', () => {
  const a = card('codex', '消息一');
  const b = card('codex', '消息二');
  const session = { isStopping: false, isWorking: false, editingQueueId: null, queue: [a, b] };
  a.settings.plan = b.settings.plan = false;
  a.settings.permissionMode = 'auto';
  b.settings.permissionMode = 'full-access';
  assert.equal(queueBatchBlock(session), 'settings');
  b.settings.permissionMode = 'ask';
  assert.equal(queueBatchBlock(session), 'settings');
  a.settings.permissionMode = 'ask';
  assert.equal(queueBatchBlock(session), undefined);
});

test('每个智能体的命令保持首位，历史、引用和附件各自处理', () => {
  for (const agent of ['pi', 'claude', 'codex', 'opencode', 'antigravity', 'cursor'] as const) {
    const item = card(agent, '/demo 参数一\n参数二');
    item.images = [photo, file];
    item.replyQuote = { author: 'user', label: null, excerpt: '选中原文' };
    const { prompt, images } = turnContent(item, history);
    assert.equal(prompt, '/demo 参数一\n参数二\n\n引用：选中原文\n\n附件 说明.md：\n显式附加内容', agent);
    assert.deepEqual(images, [{ mime: 'image/png', data: 'YQ==' }]);
  }
});

test('Pi 第一处分隔符必须为空格，保留后续换行和无参形式', () => {
  for (const separator of ['\r\n', '\n', '\r', '\t', ' ']) {
    assert.equal(turnContent(card('pi', '/skill:mygo' + separator + '甲\n乙'), history).prompt, '/skill:mygo 甲\n乙');
  }
  assert.equal(turnContent(card('pi', '/demo'), history).prompt, '/demo');
  assert.equal(turnContent({ ...card('pi', '/demo'), images: [file] }, history).prompt, '/demo \n\n附件 说明.md：\n显式附加内容');
  assert.equal(turnContent(card('claude', '/demo\n参数'), history).prompt, '/demo\n参数');
});

test('普通消息保留有效上下文，Codex 原生历史单独传输', () => {
  for (const text of ['/', '// 注释', '/tmp/test', '/目录/文件', 'x /demo', '\\server', 'https://example.invalid'])
    assert.equal(startsWithCommand(text), false);
  assert.equal(turnContent(card('codex', '$mygo-skills 请求'), history).prompt, '$mygo-skills 请求');
  const text = turnContent(card('claude', '/tmp/test'), history).prompt;
  assert.match(text, /历史问题[\s\S]*历史回答[\s\S]*当前请求：\/tmp\/test/);
  assert.doesNotMatch(text, /未完成回复/);
});

test('合并发送在任意位置遇到斜杠命令都会阻止，编辑后自动重算', () => {
  const a = card('pi', '消息一'),
    b = card('pi', '消息二');
  const session = { isStopping: false, isWorking: false, editingQueueId: null, queue: [a, b] };
  assert.equal(queueBatchBlock(session), undefined);
  b.markdown = ' /demo 参数';
  assert.equal(queueBatchBlock(session), 'command');
  assert.equal(queueBatchBlock({ ...session, queue: [b, a] }), 'command');
  assert.equal(queueBatchBlock({ ...session, isWorking: true }), 'working');
  assert.equal(queueBatchBlock({ ...session, editingQueueId: 'b' }), 'editing');
  assert.equal(queueBatchBlock({ ...session, isWorking: true, isStopping: true }), 'stopping');
  b.markdown = '参考 /demo';
  assert.equal(queueBatchBlock(session), undefined);
  b.settings.plan = false;
  assert.equal(queueBatchBlock(session), 'settings');
  b.settings.plan = true;
  a.images = Array(6).fill(photo);
  assert.equal(queueBatchBlock(session), undefined);
  b.images = [file];
  assert.equal(queueBatchBlock(session), 'limits');
});

test('Antigravity 仅对历史和附件内的命令断词，保留当前指令和文件路径', () => {
  const item = card('antigravity', '/demo 参数');
  item.images = [{ ...file, text: '/logout\n/another /src/app.ts' }];
  const first = turnContent(item, history).prompt;
  assert.equal(first, '/demo 参数\n\n附件 说明.md：\n/\u200blogout\n/\u200banother /src/app.ts');
  const second = turnContent(card('antigravity', '检查 /src/app.ts'), [{ ...history[0], markdown: '旧指令 /demo' }]).prompt;
  assert.match(second, /旧指令 \/\u200bdemo/);
  assert.match(second, /检查 \/src\/app.ts$/);
});
