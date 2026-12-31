import assert from 'node:assert/strict';
import test from 'node:test';
import { groupChanges, patchSections } from '../../../src/chat/features/chat/lib/chat-changes.ts';
import { applyStreamPatch } from '../../../src/chat/features/chat/lib/stream-buffer.ts';
import { turnActivity, turnStatus } from '../../../src/chat/features/transcript/lib/transcript-display.ts';
import { searchRow } from '../../../src/chat/features/transcript/lib/transcript-search-rows.ts';
import { readStoredHistory } from '../../../src/chat/features/chat/lib/stored-history.ts';
import type { ChatMessage, ToolLine } from '../../../src/chat/types.ts';

const initial: ChatMessage = {
  id: 'a',
  role: 'assistant',
  timestamp: 1,
  markdown: '',
  streaming: true,
  streamingPhase: 'connecting',
};

test('each turn has one activity, even after simultaneous and repeated tool frames', () => {
  assert.equal(turnActivity(initial, 'Codex'), '正在连接 Codex…');
  const thinking = applyStreamPatch(initial, { text: '', reasoning: '想法', tools: [] });
  assert.equal(turnActivity(thinking, 'Codex'), '正在思考');
  const read: ToolLine = { kind: 'read', label: '读取', filePath: 'src/main.ts', callId: 'read', lifecycle: 'running' };
  const edit: ToolLine = { kind: 'edit', label: '编辑', filePath: 'C:\\src\\main.tsx', callId: 'edit', lifecycle: 'running' };
  const started = applyStreamPatch(thinking, {
    text: '回复',
    reasoning: '',
    tools: [{ line: read }, { line: edit }, { line: edit }],
  });
  assert.equal(turnActivity(started, 'Codex'), '正在编辑 main.tsx');
  const editing = applyStreamPatch(started, { text: '', reasoning: '', tools: [{ line: { ...edit, lifecycle: 'completed' } }] });
  assert.equal(turnActivity(editing, 'Codex'), '正在读取 main.ts');
  const end = applyStreamPatch(editing, { text: '完毕', reasoning: '', tools: [{ line: { ...read, lifecycle: 'completed' } }] });
  assert.equal(turnActivity(end, 'Codex'), '正在回复');
  const finished = { ...end, streaming: false, workedSeconds: 18 };
  assert.equal(turnStatus(finished).status, '已完成 · 18 秒 · 2 次工具调用');
  assert.equal(turnStatus({ ...finished, stopped: true }).status, '已中断 · 18 秒 · 2 次工具调用');
  assert.deepEqual(searchRow(finished).markdown, ['回复完毕']);
  assert.doesNotMatch(JSON.stringify(searchRow(finished)), /想法|main\.ts/);
});

test('only one copy of replayed tools contributes to failure counts and search labels', () => {
  const toolRun = { title: '命令', lines: [{ kind: 'run' as const, label: 'bash', output: 'tool-secret', isError: true }] };
  const msg: ChatMessage = {
    ...initial,
    changeTurn: 97,
    streaming: false,
    toolRun,
    markdown: '可见',
    blocks: [
      { kind: 'reasoning', text: 'hidden' },
      { kind: 'tool-run', run: toolRun },
      { kind: 'text', text: '可见' },
    ],
  };
  assert.equal(turnStatus(msg).failed, 1);
  const row = searchRow(msg);
  assert.deepEqual(row.markdown, ['可见']);
  assert.doesNotMatch(JSON.stringify(row), /tool-secret|hidden/);
  assert.equal(readStoredHistory([msg], 0).messages[0]?.changeTurn, 97);
  assert.equal(readStoredHistory([{ ...msg, changeTurn: -3 }], 0).messages[0]?.changeTurn, undefined);
});

test('review preserves each edit including withdrawals, mapping by full relative path and turn', () => {
  const first = {
    id: '1',
    turn: 1,
    path: 'src/index.ts',
    kind: 'modified',
    callId: 'a',
    at: 1,
    added: 2,
    removed: 1,
    hasPatch: true,
    revision: 1,
    truncated: false,
    withdrawn: true,
    restored: true,
  };
  const second = { ...first, id: '2', turn: 3, withdrawn: false, restored: false, added: 3 };
  const other = { ...second, id: '3', path: 'lib/index.ts' };
  const rows = [other, second, first];
  const files = groupChanges(rows, 'file');
  assert.equal(files.size, 2);
  assert.deepEqual(files.get(first.path), { key: first.path, records: [second, first], added: 5, removed: 2 });
  const turns = groupChanges(rows, 'turn');
  assert.deepEqual(turns.get('3')?.records, [other, second]);
  assert.equal(turns.get('1')?.records[0]?.withdrawn, true);
});

test('single-column patch blocks preserve source characters, empty lines and diff headers', () => {
  const patch = '--- a/file\n+++ b/file\n@@ -1 +1 @@\n--- value\n-old\n+++ value\n+new\n\n no newline';
  const blocks = patchSections(patch).flatMap((section) => section.blocks);
  assert.equal(blocks.map((block) => block.text).join(''), patch);
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ['hunk', 'remove', 'add', 'context'],
  );
  const large = patchSections('+x\n'.repeat(60000));
  assert.ok(large.every((section) => section.lines <= 64 && section.blocks.length === 1));
  assert.equal(
    large.reduce((count, section) => count + section.lines, 0),
    60000,
  );
  assert.equal(patchSections('+++ one line')[0]?.blocks[0]?.kind, 'add');
});
