import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptsChatEvent, chatHistory, readChatReply, type PluginChatTurn } from '../../../src/chat/plugins/chat/chat-session.ts';

test('chat events require both active request and exact page instance', () => {
  const event = { instance: 'page-a', requestId: 'turn-a', sequence: 1, reply: { result: { markdown: 'checked' } } };
  assert(acceptsChatEvent({ id: 'turn-a' }, 'page-a', event));
  assert(!acceptsChatEvent({ id: 'turn-a', lastSequence: 1 }, 'page-a', event));
  assert(!acceptsChatEvent({ id: 'turn-a', lastSequence: 2 }, 'page-a', event));
  assert(!acceptsChatEvent(null, 'page-a', event));
  assert(!acceptsChatEvent({ id: 'turn-b' }, 'page-a', event));
  assert(!acceptsChatEvent({ id: 'turn-a' }, 'page-b', event));
});
test('history contains only last three successful questions for same scope and model', () => {
  const turn = (id: string, phase: PluginChatTurn['phase'] = 'done', revision = 'current'): PluginChatTurn => ({
    id,
    phase,
    revision,
    question: id,
    at: 0,
    result: { markdown: 'checked' },
  });
  assert.deepEqual(
    chatHistory(
      [
        turn('one'),
        turn('two'),
        turn('stopped', 'stopped'),
        turn('old', 'done', 'old'),
        turn('three'),
        turn('failed', 'failed'),
        turn('four'),
      ],
      'current',
    ),
    ['two', 'three', 'four'],
  );
});
test('provider results reject invalid control types, oversized and unknown structured message values', () => {
  const valid = {
    result: { markdown: '核验结果 [1]', citations: [{ id: '1', title: '原文', input: { path: 'CPS/a.md' } }] },
    state: {
      revision: 'one',
      controls: [{ id: 'scope', label: '范围', value: 'all', options: [{ value: 'all', label: '全部' }] }],
    },
  };
  assert.equal(readChatReply(valid), valid);
  for (const bad of [
    { result: { markdown: 33 } },
    { result: { markdown: 'a'.repeat(20001) } },
    { state: { revision: 'r', model: { agent: 'pi', model: 123 } } },
    { result: { markdown: '', procedure: { title: 'x', items: [{ text: 'verified', kind: { html: 'bad' } }] } } },
    { preview: { title: '原文', content: ['invalid'] } },
    { state: { revision: 'r', controls: [{ id: 'x', label: 'X', value: 'a', options: 'invalid' }] } },
  ])
    assert.throws(() => readChatReply(bad));
});
