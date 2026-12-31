import assert from 'node:assert/strict';
import test from 'node:test';
import { spacedTranscript, startDictationRun, voicePreferences } from '../../../src/chat/features/composer/lib/dictation.ts';
import type { DictationEvent } from '../../../src/mygo.ts';

function stream() {
  const delivered: unknown[][] = [];
  const errors: string[] = [];
  const states: unknown[] = [];
  const calls: string[] = [];
  const start = Promise.withResolvers<string>();
  let poll = Promise.withResolvers<DictationEvent>();
  const finish = Promise.withResolvers<void>();
  const run = startDictationRun(
    {
      start: (language, signal) => {
        calls.push(`start:${language}`);
        signal.addEventListener('abort', () => calls.push('abort'));
        return start.promise;
      },
      next: (id) => {
        calls.push(`next:${id}`);
        return poll.promise;
      },
      finish: (id) => {
        calls.push(`finish:${id}`);
        return finish.promise;
      },
      cancel: async (id) => {
        calls.push(`cancel:${id}`);
      },
    },
    'zh-CN',
    {
      change: (state) => states.push(state),
      error: (message) => errors.push(message),
      deliver: (text, intent) => delivered.push([text, intent]),
    },
  );
  const event = async (kind: string, text = '', message = '') => {
    await Promise.resolve(); // Let Start register its first poll before advancing the stream.
    const previous = poll;
    poll = Promise.withResolvers<DictationEvent>();
    previous.resolve({ kind, text, message });
    await Promise.resolve();
  };
  return { run, delivered, calls, errors, states, start, event, finish, poll };
}

test('voice is opt-in; malformed settings cannot enable capture or select arbitrary modes', () => {
  assert.deepEqual(voicePreferences({ enabled: 'true', mode: 'invalid', language: 'bad' }), {
    enabled: false,
    mode: 'auto',
    language: 'auto',
  });
  assert.deepEqual(voicePreferences({ enabled: true, mode: 'hold', language: 'ja-JP' }), {
    enabled: true,
    mode: 'hold',
    language: 'ja-JP',
  });
});

test('dictation separates words at both edges and keeps CJK, quotes, whitespace and punctuation intact', () => {
  assert.equal(spacedTranscript('left', 'inside', 'right'), ' inside ');
  assert.equal(spacedTranscript('你好', '世界', '。'), '世界');
  assert.equal(spacedTranscript('he said "', 'hi', '".'), 'hi');
  assert.equal(spacedTranscript('(', 'one', ')'), 'one');
  assert.equal(spacedTranscript('first\n', 'next', ' word'), 'next');
  assert.equal(spacedTranscript('𠀀', 'a', '!'), 'a');
  assert.equal(spacedTranscript('안녕', '친구', ''), ' 친구');
});

test('only the final transcript lands, queued intent runs once, and late finish failures are ignored', async () => {
  const f = stream();
  f.start.resolve('first');
  await f.event('ready');
  await f.event('partial', 'one');
  await f.event('partial', 'one two');
  assert.deepEqual(f.states.at(-1), { phase: 'listening', preview: 'one two', queued: false });
  f.run.finish('send');
  f.run.finish('steer');
  assert.equal(f.calls.filter((c) => c === 'finish:first').length, 1);
  await f.event('final', ' one two. ');
  assert.equal(f.delivered.length, 0);
  await f.event('stopped');
  await f.run.settled;
  f.finish.reject(new Error('late'));
  await Promise.resolve();
  assert.deepEqual(f.delivered, [['one two.', 'send']]);
  assert.deepEqual(f.errors, []);
  assert.equal(f.states.at(-1), null);
});

test('early release aborts startup and disposes a late native id without ever reading it', async () => {
  const f = stream();
  f.run.finish();
  f.start.resolve('late');
  await f.run.settled;
  assert.deepEqual(f.calls, ['start:zh-CN', 'abort', 'cancel:late']);
  assert.deepEqual(f.delivered, []);
});

test('cancelling the old draft while finishing drops late events and the queued send', async () => {
  const f = stream();
  f.start.resolve('old');
  await f.event('ready');
  f.run.finish('send');
  await f.event('final', 'never insert');
  f.run.cancel();
  f.run.cancel();
  await f.event('stopped');
  await f.run.settled;
  assert.equal(f.calls.filter((c) => c === 'cancel:old').length, 1);
  assert.deepEqual(f.delivered, []);
  assert.deepEqual(f.errors, []);
});

test('denied permission, failed poll, native error, and no final all preserve the draft', async () => {
  for (const fault of ['permission', 'poll', 'error', 'empty']) {
    const f = stream();
    if (fault === 'permission') f.start.reject(new Error('permission_denied'));
    else {
      f.start.resolve('id');
      if (fault === 'poll') f.poll.reject(new Error('read failed'));
      else {
        await f.event('partial', 'tentative');
        f.run.finish('send');
        await f.event(fault === 'empty' ? 'stopped' : 'error', '', 'recognizer failed');
      }
    }
    await f.run.settled;
    assert.deepEqual(f.delivered, []);
    assert.equal(f.errors.length, 1);
    if (fault === 'permission') assert.match(f.errors[0]!, /权限/);
    assert.equal(f.states.at(-1), null);
  }
});
