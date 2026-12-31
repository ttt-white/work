import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_VAULT_VIEW,
  filterVaultRows,
  normalizeVaultView,
  nextVaultDepth,
  VAULT_AGENTS,
  vaultAdjustmentCount,
  vaultCodexResume,
  vaultDetailTurns,
  vaultMessages,
  vaultPreviewText,
  vaultTabTitle,
  cleanVaultDisplayText,
} from '../../../src/chat/features/sidebar/lib/vault-view.ts';

test('only a Codex record in its owning workspace can target a saved thread', () => {
  const threadId = '00000000-0000-7000-8000-000000000000';
  const record = { id: 'codex:' + threadId, agent: 'codex', projectPath: '/one', filePath: 'rollout.jsonl' };
  assert.deepEqual(vaultCodexResume(record, '/one'), { threadId, filePath: record.filePath });
  assert.equal(vaultCodexResume(record, '/other'), null);
  for (const patch of [{ id: 'live:' + threadId }, { agent: 'pi' }, { filePath: '' }, { id: 'codex:partial' }]) {
    assert.equal(vaultCodexResume({ ...record, ...patch }, '/one'), null);
  }
});

test('a null session preview reads as empty without mutating the record or copying existing messages', () => {
  const empty = { messages: null };
  assert.deepEqual(vaultMessages(empty), []);
  assert.equal(empty.messages, null);
  const messages = [{ role: 'user', text: '保留原始 **格式**' }];
  assert.equal(vaultMessages({ messages }), messages);
});

test('vault details omit a duplicated prompt while retaining an equally named reply', () => {
  const prompt = { role: 'user', text: '你好' };
  const reply = { role: 'assistant', text: '你好' };
  assert.deepEqual(vaultDetailTurns(' 你好 ', [prompt, reply, { ...reply, text: ' 你好 ' }]), [reply]);
  const title = 'A long title for the original message';
  const next = { role: 'user', text: 'Hi again' };
  assert.deepEqual(vaultDetailTurns(title, [{ role: 'user', text: title.slice(0, 24) }, next]), [next]);
  assert.deepEqual(vaultDetailTurns('Hi', [next]), [next]);
});

test('recent turns are limited after filtering and deduplicating adjacent messages by role', () => {
  const turns = ['one', 'two', 'three', 'three'].map((text, i) => ({ role: i % 2 ? 'assistant' : 'user', text }));
  assert.deepEqual(
    vaultDetailTurns('', [...turns, { role: 'assistant', text: ' THREE ' }, { role: 'system', text: 'info' }]),
    turns.slice(-3),
  );
});

test('vault view keeps an intentionally empty and deduplicated agent selection', () => {
  assert.deepEqual(normalizeVaultView({ agents: [] }).agents, []);
  const view = normalizeVaultView({
    agents: ['pi', 'unrecognized', 'claude', 'pi'],
    group: 'agent',
    depth: 500,
    hideEmpty: true,
  });
  assert.deepEqual(view, { agents: ['claude', 'pi'], group: 'agent', depth: 500, hideEmpty: true });
  assert.equal(vaultAdjustmentCount(view), 4);
  assert.equal(vaultAdjustmentCount(DEFAULT_VAULT_VIEW), 0);
  assert.deepEqual(normalizeVaultView({ group: 'unknown', depth: -1 }), DEFAULT_VAULT_VIEW);
});

test('vault multi-select is a union and hiding empty rows leaves nonempty peers', () => {
  const rows = [
    { agent: 'pi', messageCount: 3 },
    { agent: 'pi', messageCount: 0 },
    { agent: 'codex', messageCount: 2 },
    { agent: 'claude', messageCount: 1 },
  ];
  assert.deepEqual(filterVaultRows(rows, { ...DEFAULT_VAULT_VIEW, agents: ['pi', 'claude'] }), [rows[0], rows[1], rows[3]]);
  assert.deepEqual(filterVaultRows(rows, { ...DEFAULT_VAULT_VIEW, agents: ['pi', 'claude'], hideEmpty: true }), [
    rows[0],
    rows[3],
  ]);
  assert.deepEqual(filterVaultRows(rows, { ...DEFAULT_VAULT_VIEW, agents: [] }), []);
});

test('历史筛选保留 Antigravity，迁移旧版全选并忽略已停用的智能体', () => {
  const legacy = ['claude', 'pi', 'codex'];
  assert.deepEqual(normalizeVaultView({ agents: legacy }).agents, VAULT_AGENTS);
  assert.deepEqual(normalizeVaultView({ agents: legacy, agentVersion: 2 }).agents, ['claude', 'codex', 'pi']);
  const rows = ['cursor', 'opencode', 'antigravity'].map((agent) => ({ agent, messageCount: 1 }));
  const previous = normalizeVaultView({ agents: [...legacy, ...rows.map((row) => row.agent)], agentVersion: 2 });
  assert.deepEqual(previous.agents, VAULT_AGENTS);
  assert.deepEqual(filterVaultRows(rows, DEFAULT_VAULT_VIEW), [rows[2]]);
  assert.deepEqual(filterVaultRows(rows, normalizeVaultView({ agents: ['cursor', 'opencode'] })), []);
  assert.deepEqual(filterVaultRows(rows, normalizeVaultView({ agents: ['antigravity'] })), [rows[2]]);
});

test('历史满页后每次多取 250 条，保留 750 的设置与本机索引上限', () => {
  assert.equal(nextVaultDepth(250, 249), undefined);
  assert.equal(nextVaultDepth(250, 250), 500);
  assert.equal(nextVaultDepth(500, 500), 750);
  assert.equal(normalizeVaultView({ depth: 750 }).depth, 750);
  assert.equal(nextVaultDepth(750, 750), 1000);
  assert.equal(nextVaultDepth(1000, 1000), undefined);
});

test('history tab titles shorten the readable text without splitting emoji or encoded characters', () => {
  assert.equal(vaultTabTitle('**检查**&#x20;工作区'), '检查 工作区');
  const prefix = '测'.repeat(35);
  assert.equal(vaultTabTitle(prefix + '&#x1F4C1;'), prefix + '📁');
  assert.equal(vaultTabTitle(prefix + '👩‍💻工作区'), prefix + '👩‍💻…');
});

test('history previews decode a single layer of whitespace and character entities as plain text', () => {
  const original = '主题&#x20;测试&#32;与&nbsp;示例 &amp; &quot;A&quot; &#x1F4C1;';
  assert.equal(vaultPreviewText(original), '主题 测试 与 示例 & "A" 📁');
  assert.equal(cleanVaultDisplayText(original), original);
  assert.equal(vaultPreviewText('&lt;em&gt;A&lt;/em&gt; &amp;lt;'), '<em>A</em> &lt;');
  for (const malformed of ['&#0;', '&#xD800;', '&#x110000;', '&#99999999;', '&#x2', '&unknown;']) {
    assert.equal(vaultPreviewText(malformed), malformed);
  }
});

test('flattened Markdown stays readable without altering command pipes, globs or copied prompts', () => {
  const prompt = '## **文件清单** | 路径 | 大小 | |---|---:| | `/src` | **81 GB** | | docs | 5 GB |';
  assert.equal(vaultPreviewText(prompt), '文件清单 路径 · 大小；/src · 81 GB；docs · 5 GB');
  assert.equal(cleanVaultDisplayText(prompt), prompt);
  assert.equal(vaultPreviewText('查看 [文档](https://example.com) 和 **未完内容…'), '查看 文档 和 未完内容…');
  assert.equal(vaultPreviewText('<skill name="style">notes</skill> **界面**'), '界面');
  assert.equal(vaultPreviewText('<skill name="style">notes</skill>'), '/skill:style');
  for (const literal of ['src/**/*.ts src/**/*.tsx', 'cat a | sort || exit 1', 'A | B', 'a_b_c', 'x ** 2', 'C:\\dev\\main.ts']) {
    assert.equal(vaultPreviewText(literal), literal);
  }
});

test('history removes repeated title and first prompt from recent turns while keeping original message objects', () => {
  const prompt = '检查主题选择、自动化列表和项目看板在不同窗口宽度下的显示效果';
  const answer = { role: 'assistant', text: '**工作区**&#x20;完成' };
  const question = { role: 'user', text: '下一个问题' };
  const turns = vaultDetailTurns(
    '已重命名',
    [{ role: 'user', text: prompt.slice(0, 25) + '…' }, answer, { role: 'assistant', text: '工作区 完成' }, question],
    prompt,
  );
  assert.deepEqual(turns, [answer, question]);
  assert.equal(turns[0], answer);
  assert.equal(answer.text, '**工作区**&#x20;完成');
});
