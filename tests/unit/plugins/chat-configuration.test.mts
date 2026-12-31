import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatProviderInput, ChatProviderState } from '../../../packages/plugin-sdk/src/sdk.ts';
import { ChatConfiguration } from '../../../src/chat/plugins/chat/chat-configuration.ts';
import { chatReplyText } from '../../../src/chat/plugins/chat/chat-session.ts';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const calls: {
    input: ChatProviderInput;
    signal: AbortSignal;
    resolve(value: ChatProviderState): void;
    reject(error: Error): void;
  }[] = [];
  const accepted: ChatProviderState[] = [],
    errors: unknown[] = [],
    pending: boolean[] = [];
  const queue = new ChatConfiguration({
    load: (input, signal) => new Promise((resolve, reject) => calls.push({ input, signal, resolve, reject })),
    accept: (state) => accepted.push(state),
    reject: (error) => errors.push(error),
    pending: (busy) => pending.push(busy),
  });
  return { queue, calls, accepted, errors, pending };
}

test('scope changes are serialized, coalesced and only the latest response commits', async () => {
  const { queue, calls, accepted, pending } = fixture();
  queue.resume();
  queue.request({ op: 'state', controls: { system: 'CPS' } });
  queue.request({ op: 'state', controls: { system: '' } });
  assert.equal(calls.length, 1);
  assert.equal(queue.busy, true);
  calls[0]!.resolve({ revision: 'old' });
  await flush();
  assert.deepEqual(accepted, []);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]!.input, { op: 'state', controls: { system: '' } });
  calls[1]!.resolve({ revision: 'latest' });
  await flush();
  assert.deepEqual(accepted, [{ revision: 'latest' }]);
  assert.equal(queue.busy, false);
  assert.equal(pending.at(-1), false);
});

test('refresh and scope changes preserve the latest queued model write and its controls', async () => {
  const { queue, calls, accepted } = fixture();
  queue.resume();
  calls[0]!.resolve({ revision: 'initial' });
  await flush();
  queue.request({ op: 'configure', model: { agent: 'pi', model: 'first' } });
  queue.request({ op: 'configure', model: { agent: 'claude', model: 'latest' } });
  queue.request({ op: 'state', controls: { system: 'CPS' } });
  queue.request();
  assert.equal(calls.length, 2);
  calls[1]!.resolve({ revision: 'superseded' });
  await flush();
  assert.deepEqual(calls[2]!.input, {
    op: 'configure',
    model: { agent: 'claude', model: 'latest' },
    controls: { system: 'CPS' },
  });
  calls[2]!.resolve({ revision: 'latest' });
  await flush();
  assert.deepEqual(
    accepted.map((state) => state.revision),
    ['initial', 'latest'],
  );
});

test('only current configuration errors surface and a later refresh can recover', async () => {
  const { queue, calls, accepted, errors } = fixture();
  queue.resume();
  queue.request();
  calls[0]!.reject(new Error('obsolete'));
  await flush();
  assert.deepEqual(errors, []);
  calls[1]!.reject(new Error('current'));
  await flush();
  assert.equal((errors[0] as Error).message, 'current');
  queue.request();
  calls[2]!.resolve({ revision: 'recovered' });
  await flush();
  assert.equal(accepted.at(-1)?.revision, 'recovered');
});

test('hidden and disposed frames discard late replies and resume with a fresh provider read', async () => {
  const { queue, calls, accepted, errors } = fixture();
  queue.resume();
  queue.request({ op: 'state', controls: { system: 'CPS' } });
  queue.pause();
  assert.equal(calls[0]!.signal.aborted, true);
  queue.resume();
  calls[0]!.resolve({ revision: 'hidden' });
  await flush();
  assert.deepEqual(accepted, []);
  assert.deepEqual(calls[1]!.input, { op: 'state' });
  queue.dispose();
  calls[1]!.reject(new Error('detached'));
  await flush();
  assert.deepEqual(errors, []);
  queue.resume();
  assert.equal(calls.length, 2);
});

test('a hidden accepted write settles before the resumed refresh starts', async () => {
  const { queue, calls, accepted } = fixture();
  queue.resume();
  calls[0]!.resolve({ revision: 'initial' });
  await flush();
  queue.request({ op: 'configure', input: { source: 'local' } });
  queue.pause();
  queue.resume();
  assert.equal(calls[1]!.signal.aborted, false);
  assert.equal(calls.length, 2);
  calls[1]!.resolve({ revision: 'write-completed' });
  await flush();
  assert.equal(calls[2]!.input.op, 'state');
  calls[2]!.resolve({ revision: 'canonical' });
  await flush();
  assert.deepEqual(
    accepted.map((state) => state.revision),
    ['initial', 'canonical'],
  );
});

test('text providers receive bounded multiline reply context without changing plain sends', () => {
  assert.equal(chatReplyText('question'), 'question');
  assert.equal(chatReplyText('question', { messageId: '1', author: 'agent', excerpt: 'one\ntwo' }), '> one\n> two\n\nquestion');
  assert.equal(
    chatReplyText('q', { messageId: '1', author: 'user', excerpt: 'x'.repeat(2000) }),
    '> ' + 'x'.repeat(1600) + '\n\nq',
  );
});
