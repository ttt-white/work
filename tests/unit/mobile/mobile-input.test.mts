import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalInput } from '../../../src/chat/mobile/terminal/terminal-input.ts';
import { mobileEntry, mobilePairLink, mobilePairURL } from '../../../src/chat/features/remote/lib/mobile-link.ts';

test('手机入口只从同一台 443 中继推导，配对材料仅出现在片段内', () => {
  const entry = mobileEntry('wss://relay.example.org:443');
  assert.equal(entry, 'https://relay.example.org:9443/mobile/');
  const link = 'work://pair/v1#sample';
  const url = mobilePairURL(entry, link);
  assert.equal(new URL(url).search, '');
  assert.equal(new URL(url).hash, '#pair=sample');
  assert.equal(mobilePairLink(url, new URL(entry).origin), link);
  assert.equal(mobilePairLink(' ' + link + ' ', new URL(entry).origin), link);
  const legacy = 'chat://pair/v1#sample';
  assert.equal(mobilePairLink(legacy, new URL(entry).origin), link);
  assert.equal(mobilePairURL(entry, legacy), url);
  assert.throws(() => mobilePairLink('other://pair/v1#sample', new URL(entry).origin));
  assert.throws(() => mobilePairLink(url, 'https://other.example.org:9443'));
  for (const endpoint of [
    '',
    'ws://relay.example.org',
    'wss://example.org:80',
    'wss://user@example.org',
    'wss://example.org/other',
    'wss://example.org?q',
    'wss://example.org#x',
  ])
    assert.equal(mobileEntry(endpoint), '');
});

test('连续终端按键保序合并，确认后才通知发送成功', async () => {
  const first = Promise.withResolvers<void>();
  const writes: string[] = [];
  const queue = terminalInput(
    async (text) => {
      writes.push(text);
      if (writes.length === 1) await first.promise;
    },
    () => assert.fail(),
  );
  const results = ['a', '你好', '\t', '\r'].map(queue.send);
  assert.deepEqual(writes, ['a']);
  first.resolve();
  assert.deepEqual(await Promise.all(results), [true, true, true, true]);
  assert.deepEqual(writes, ['a', '你好\t\r']);
});
test('断线或写入失败不会补发回车，超出上限不发送', async () => {
  for (const disconnect of [true, false]) {
    const first = Promise.withResolvers<void>();
    const writes: string[] = [],
      issues: unknown[] = [];
    const queue = terminalInput(
      async (text) => {
        writes.push(text);
        if (writes.length === 1) await first.promise;
      },
      (e) => issues.push(e),
    );
    const start = queue.send('command');
    const enter = queue.send('\r');
    if (disconnect) {
      queue.clear();
      first.resolve();
    } else first.reject(new Error('unknown'));
    assert.deepEqual(await Promise.all([start, enter]), [false, false]);
    assert.equal(issues.length, disconnect ? 0 : 1);
    assert.equal(await queue.send('汉'.repeat(24000)), false);
    assert.equal(await queue.send('new'), true);
    assert.deepEqual(writes, ['command', 'new']);
  }
});
