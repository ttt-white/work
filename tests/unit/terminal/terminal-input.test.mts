import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerminalWriter } from '../../../src/chat/features/terminal/lib/terminal-input.ts';

test('同一终端等待粘贴完成后再发送回车，其他分屏可以同时输入', async () => {
  const gate = Promise.withResolvers<void>();
  const writes: string[] = [];
  const write = createTerminalWriter(async (id, data) => {
    writes.push(id + data);
    if (data === '粘贴') await gate.promise;
  });
  const first = write('a', '粘贴');
  const enter = write('a', '\r');
  await write('b', '其他输入');
  assert.deepEqual(writes, ['a粘贴', 'b其他输入']);
  gate.resolve();
  await Promise.all([first, enter, write('a', '下一条')]);
  assert.deepEqual(writes, ['a粘贴', 'b其他输入', 'a\r', 'a下一条']);
});

test('粘贴写入失败时丢弃已排队的回车，下次独立输入仍可用', async () => {
  const writes: string[] = [];
  const write = createTerminalWriter(async (_id, data) => {
    writes.push(data);
    if (data === '粘贴') throw new Error('写入失败');
  });
  await Promise.all([assert.rejects(write('a', '粘贴'), /写入失败/), assert.rejects(write('a', '\r'), /写入失败/)]);
  await write('a', '重试');
  assert.deepEqual(writes, ['粘贴', '重试']);
});
