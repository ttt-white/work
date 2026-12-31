import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasTurnDetails,
  toolOutcome,
  turnActivity,
  turnDetails,
  turnStatus,
} from '../../../src/chat/features/transcript/lib/transcript-display.ts';
import { searchRow } from '../../../src/chat/features/transcript/lib/transcript-search-rows.ts';
import type { ChatMessage, ToolLine, ToolRun } from '../../../src/chat/types.ts';

const message: ChatMessage = { id: 'a', role: 'assistant', timestamp: 1, markdown: '检查完成' };
const command: ToolLine = { kind: 'run', label: 'bash', command: 'pnpm test' };
const run: ToolRun = {
  title: '执行',
  lines: [
    { ...command, lifecycle: 'failed', output: '未展开的工具输出' },
    { ...command, lifecycle: 'interrupted', isError: true },
    { ...command, isError: true },
  ],
};

test('tool outcomes distinguish explicit interruption, lifecycle failure and legacy errors', () => {
  assert.deepEqual(run.lines.map(toolOutcome), ['failed', 'interrupted', 'failed']);
  assert.equal(toolOutcome({ ...command, isError: true, lifecycle: 'failed' }), 'failed');
  assert.equal(toolOutcome({ ...command, lifecycle: 'completed' }), 'completed');
  assert.equal(
    turnActivity({ ...message, toolRun: { title: '', lines: [...run.lines, { ...command, lifecycle: 'running' }] } }, 'Codex'),
    '正在运行命令',
  );
});

test('ordered tool blocks take precedence over aggregates, without duplicate failure counts', () => {
  const row: ChatMessage = {
    ...message,
    toolRun: run,
    blocks: [
      { kind: 'tool-run', run: { ...run, lines: run.lines.slice(0, 1) } },
      { kind: 'reasoning', text: '下一步' },
      { kind: 'text', text: message.markdown },
      { kind: 'tool-run', run: { ...run, lines: run.lines.slice(1) } },
    ],
  };
  const blocks = turnDetails(row);
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ['tool-run', 'reasoning', 'tool-run'],
  );
  assert.deepEqual(
    blocks.flatMap((block) => (block.kind === 'tool-run' ? block.run.lines : [])),
    run.lines,
  );
  assert.equal(turnStatus(row).failed, 2);
  assert.equal(turnStatus(row).interrupted, 1);
  assert.equal(row.blocks?.length, 4);
});

test('missing and empty ordered runs fall back to summary tools, preserving reasoning', () => {
  for (const blocks of [
    [],
    [{ kind: 'reasoning' as const, text: '思考' }],
    [{ kind: 'tool-run' as const, run: { title: '', lines: [] } }],
  ]) {
    const row = { ...message, blocks, reasoning: '思考', toolRun: run };
    assert.deepEqual(turnDetails(row), [
      { kind: 'reasoning', text: '思考' },
      { kind: 'tool-run', run },
    ]);
    assert.equal(turnStatus(row).failed, 2);
    assert.equal(turnStatus(row).interrupted, 1);
  }
});

test('empty ordered and aggregate records offer no disclosure, status or search label', () => {
  const empty = { title: '工具', lines: [] };
  const row: ChatMessage = {
    ...message,
    toolRun: empty,
    blocks: [
      { kind: 'reasoning', text: '  ' },
      { kind: 'tool-run', run: empty },
    ],
  };
  assert.equal(hasTurnDetails(row), false);
  assert.deepEqual(turnDetails(row), []);
  assert.equal(turnStatus(row).status, '');
  assert.deepEqual(searchRow(row).labels, []);
  assert.equal(hasTurnDetails({ ...row, toolRun: run }), true);
});

test('search indexes the whole prompt but excludes folding controls, hidden thoughts and tool output', () => {
  const markdown = '多行内容\n\n'.repeat(70) + '最后一行';
  const prompt = searchRow({ ...message, markdown, role: 'user' });
  assert.deepEqual(prompt.markdown, [markdown]);
  assert.deepEqual(prompt.labels, []);
  const reply = searchRow({ ...message, reasoning: '未展开的推理', toolRun: run });
  assert.deepEqual(reply.markdown, [message.markdown]);
  assert.doesNotMatch(JSON.stringify(reply), /未展开|pnpm/);
  assert.match(reply.labels.join(''), /2 个工具失败.*1 个工具中断/);
});

test('diff-only history blocks do not suppress aggregate failures or duplicate tool calls', () => {
  const diffs: ToolRun['diffs'] = [{ path: 'a.ts', changeKind: 'modified', added: 1, removed: 1, lines: ['-a', '+b'] }];
  const row: ChatMessage = {
    ...message,
    toolRun: { ...run, diffs },
    blocks: [{ kind: 'tool-run', run: { title: '编辑', lines: [], diffs } }],
  };
  const details = turnDetails(row);
  assert.equal(details.length, 1);
  assert.deepEqual(details[0]?.kind === 'tool-run' && details[0].run.lines, run.lines);
  assert.deepEqual(details[0]?.kind === 'tool-run' && details[0].run.diffs, diffs);
  assert.equal(turnStatus(row).failed, 2);
  assert.equal(turnStatus(row).interrupted, 1);
});
