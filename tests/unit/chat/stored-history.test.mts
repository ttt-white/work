import assert from 'node:assert/strict';
import test from 'node:test';
import { chatSummary } from '../../../src/chat/features/chat/lib/chat-summary.ts';
import { codexSeedHistory } from '../../../src/chat/features/chat/lib/codex-conversation.ts';
import { readStoredHistory, readStoredSelections } from '../../../src/chat/features/chat/lib/stored-history.ts';
import { searchRow } from '../../../src/chat/features/transcript/lib/transcript-search-rows.ts';

const before = { id: '1', role: 'user', timestamp: 12345, markdown: '之前的消息' };
const after = { id: '2', role: 'assistant', timestamp: 12346, markdown: '有效回答' };

test('恢复历史时隔离损坏行，压缩上下文的边界跟着有效行移动', () => {
  const raw = [null, before, { ...before, markdown: null }, 1, { id: 'broken' }, after, { ...after, id: '3', timestamp: 1e18 }];
  const { messages, historyStart } = readStoredHistory(raw, 4);
  assert.deepEqual(messages, [before, after]);
  assert.equal(historyStart, 1);
  assert.equal(chatSummary(messages).count, 2);
  assert.deepEqual(codexSeedHistory(messages.slice(historyStart)), [{ role: 'assistant', text: after.markdown }]);
  assert.equal(readStoredHistory(raw, -1).historyStart, 0);
  assert.equal(readStoredHistory(raw, 100).historyStart, 2);
  assert.deepEqual(readStoredHistory({}, false), { messages: [], historyStart: 0 });
});

test('损坏的附件、引用、推理、工具和技能信息不会妨碍显示或搜索正文', () => {
  const file = { id: 'a', kind: 'file', name: '保留.txt', text: '笔记', dataUrl: '' };
  const run = { title: '工具', lines: [{ kind: 'read', label: '读取' }] };
  const { messages } = readStoredHistory(
    [
      { ...before, images: [null, file], replyQuote: { author: 'user', excerpt: [] }, pickedSkills: [null, {}] },
      { ...after, toolRun: { ...run, lines: [null] }, blocks: [null], reasoning: 8, streaming: true },
      {
        ...after,
        id: '3',
        markdown: '最后一行',
        toolRun: run,
        blocks: [
          { kind: 'tool-run', run },
          { kind: 'text', text: '已被最终回复替换的流式片段' },
        ],
      },
    ],
    0,
  );
  assert.deepEqual(messages[0], { ...before, images: [file], pickedSkills: [] });
  assert.deepEqual(messages[1], { ...after, stopped: true });
  assert.deepEqual(messages[2]?.toolRun, run);
  // 保留原始块供详情使用，搜索只索引当前显示的正文。
  assert.deepEqual(messages[2]?.blocks?.[1], { kind: 'text', text: '已被最终回复替换的流式片段' });
  assert.deepEqual(
    messages.map(searchRow).flatMap((row) => row.markdown),
    ['之前的消息', '有效回答', '最后一行'],
  );
});

test('重复消息 ID 只恢复一次，无效智能体和模型参数不进入选择器', () => {
  const { messages } = readStoredHistory([before, before, { ...after, agent: 'unknown' }], undefined);
  assert.deepEqual(messages, [before, after]);
  assert.deepEqual(
    readStoredSelections({
      pi: null,
      codex: { model: 'local', effort: [], fastMode: true },
      claude: { model: 5 },
      other: { model: 'skip' },
    }),
    { codex: { model: 'local', fastMode: true } },
  );
});

test('恢复中断的流时只标记未完成的工具，保留原始数据，不接收半完成的转移', () => {
  const run = {
    title: '处理文件',
    lines: [
      { kind: 'read', label: '读取', lifecycle: 'completed' },
      { kind: 'edit', label: '写入', lifecycle: 'running' },
    ],
  };
  const raw = [{ ...after, streaming: true, toolRun: run, blocks: [{ kind: 'tool-run', run }] }];
  const [message] = readStoredHistory(raw, 0).messages;
  assert.equal(message?.stopped, true);
  assert.deepEqual(
    message?.toolRun?.lines.map((line) => line.lifecycle),
    ['completed', 'interrupted'],
  );
  assert.deepEqual(message?.blocks, [{ kind: 'tool-run', run: message?.toolRun }]);
  assert.equal(run.lines[1]?.lifecycle, 'running');
  assert.deepEqual(readStoredHistory(raw, 0, true).messages, []);
});

test('完整转移保留引用、技能、智能体切换和工具差异，损坏的嵌套字段不能触发接收确认', () => {
  const prompt = {
    ...before,
    kind: 'message',
    replyQuote: { author: 'agent', label: null, excerpt: '上一次回答' },
    pickedSkills: [{ name: 'notes', token: '/notes', agent: 'pi', offset: 0 }],
  };
  const switchRow = {
    ...after,
    id: 'switch',
    kind: 'harness-switch',
    harnessSwitch: { fromAgent: 'pi', toAgent: 'codex', fromModelLabel: 'A', toModelLabel: 'B', via: 'composer' },
  };
  const diff = { path: 'readme.md', changeKind: 'added', added: 1, removed: 0, lines: ['+hello'] };
  const line = { kind: 'edit', label: '写入', lifecycle: 'completed', isError: false };
  const run = { title: '工具', lines: [line], diffs: [diff] };
  const response = { ...after, sourceWorkspacePath: '/beta', blocks: [{ kind: 'tool-run', run }] };
  const raw = [prompt, switchRow, response];
  assert.deepEqual(readStoredHistory(raw, 1, true), { messages: raw, historyStart: 1 });
  for (const broken of [
    { ...response, sourceWorkspacePath: [] },
    { ...prompt, replyQuote: { ...prompt.replyQuote, author: 'unknown' } },
    { ...prompt, pickedSkills: [false] },
    { ...after, toolRun: { ...run, diffs: [null] } },
    { ...after, toolRun: { ...run, diffs: [{ ...diff, lines: [false] }] } },
    { ...after, toolRun: { ...run, lines: [{ ...line, lifecycle: {} }] } },
    { ...after, blocks: [{ kind: 'tool-run', run: null }] },
  ]) {
    assert.equal(readStoredHistory([broken], 0).messages[0]?.markdown, broken.markdown);
    assert.deepEqual(readStoredHistory([broken], 0, true).messages, []);
  }
});
