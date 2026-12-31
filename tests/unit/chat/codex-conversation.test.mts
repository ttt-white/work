import assert from 'node:assert/strict';
import test from 'node:test';
import { selectModel } from '../../../src/chat/data.ts';
import { codexSeedHistory, storedCodexResume } from '../../../src/chat/features/chat/lib/codex-conversation.ts';
import type { ChatMessage } from '../../../src/chat/types.ts';

const id = '02a2ad41-ea9c-74e3-8441-2553593fd77f';
const handle = { threadId: id, filePath: '/local/sessions/rollout-' + id + '.jsonl' };
test('a restored thread needs a matching explicit reference, never just a replay source', () => {
  assert.deepEqual(storedCodexResume(handle, 'codex:' + id), handle);
  assert.equal(storedCodexResume(undefined, 'codex:' + id), null);
  assert.equal(storedCodexResume(handle, 'pi:' + id), null);
  assert.equal(storedCodexResume({ ...handle, filePath: 'test.txt' }, 'codex:' + id), null);
  assert.equal(storedCodexResume({ ...handle, threadId: 'other' }, 'codex:other'), null);
});

test('fork seeds contain only bounded, settled messages in chronological role order', () => {
  const msg = (markdown: string, role: 'user' | 'assistant' = 'user', props: Partial<ChatMessage> = {}) =>
    ({ id: 'test', role, markdown, timestamp: 1, ...props }) as ChatMessage;
  const messages = [
    msg('one'),
    msg('answer', 'assistant'),
    msg('stream', 'assistant', { streaming: true }),
    msg('stale', 'assistant', { stopped: true }),
    msg('error', 'assistant', { failed: true }),
    msg('  '),
  ];
  assert.deepEqual(codexSeedHistory(messages), [
    { role: 'user', text: 'one' },
    { role: 'assistant', text: 'answer' },
  ]);
  assert.deepEqual(
    codexSeedHistory(Array.from({ length: 29 }, (_, i) => msg(String(i)))).map((row) => row.text),
    Array.from({ length: 24 }, (_, i) => String(5 + i)),
  );
  assert.equal(codexSeedHistory([msg('discard'), msg('x'.repeat(50000))])[0]?.text.length, 48000);
});

test('configured Codex defaults are applied before the first turn and a manual change is retained', () => {
  const base = {
    agent: 'codex',
    value: 'recommended',
    label: 'Recommended',
    default: false,
    efforts: ['low', 'high'],
    defaultEffort: 'low',
    fast: true,
    contextWindow: 1000,
  };
  const models = [base, { ...base, value: 'configured', default: true, defaultEffort: 'high', defaultFastMode: true }];
  assert.deepEqual(selectModel(models, { model: '' }), { model: 'configured', effort: 'high', fastMode: true });
  const changed = { model: 'configured', effort: 'low', fastMode: false };
  assert.deepEqual(selectModel(models, changed), changed);
  assert.equal(selectModel(models, { ...changed, effort: 'invalid' }).effort, 'high');
  assert.equal(selectModel(models, { model: 'recommended' }).fastMode, false);
});
