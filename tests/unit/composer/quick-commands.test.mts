import assert from 'node:assert/strict';
import test from 'node:test';
import {
  quickCommandMatches,
  quickCommandSize,
  readQuickCommands,
  searchQuickCommands,
  startShellCommand,
  terminalCommandLine,
} from '../../../src/chat/features/composer/lib/quick-commands.ts';
import type { QuickCommand } from '../../../src/chat/types.ts';

const demo: QuickCommand = {
  id: 'shell',
  scope: 'workspace',
  workspacePath: '/atlas',
  title: '检查项目',
  command: 'pwd',
  action: 'terminal-command',
  appendEnter: false,
};
const prompt: QuickCommand = {
  id: 'agent',
  scope: 'global',
  title: '代码审查',
  command: '请检查 atlas',
  action: 'agent-prompt',
  agent: 'pi',
};

test('旧快捷提示词始终作为草稿，损坏或未指定项目的执行记录不会变为全局命令', () => {
  const old = { id: 'old', scope: 'global', command: 'echo 1', title: '旧提示词' };
  const parsed = readQuickCommands(
    [
      null,
      old,
      { ...demo, id: 'old' },
      { ...demo, workspacePath: '' },
      { ...demo, appendEnter: undefined },
      { ...demo, command: 'foo\x1b[201~' },
      { ...demo, action: 'other' },
      { ...prompt, agent: 'unknown' },
      demo,
      prompt,
    ],
    ['pi'],
  );
  assert.deepEqual(parsed, [{ ...old, action: 'draft' }, demo, prompt]);
  assert.deepEqual(readQuickCommands(JSON.parse(JSON.stringify(parsed)), ['pi']), parsed);
  assert.equal(quickCommandMatches(demo, '/atlas-feature', '/atlas'), true);
  assert.equal(quickCommandMatches(demo, '/atlas-feature', '/other'), false);
  assert.equal(quickCommandMatches(prompt, '/atlas-feature', '/other'), true);
});

test('快捷命令先匹配名称，再匹配智能体和正文，保留稳定顺序并限制查询字节', () => {
  const cards = [
    prompt,
    { ...demo, title: 'check PI' },
    { ...demo, title: 'Pi draft' },
    { ...demo, title: 'pi' },
    { ...demo, title: 'test', command: 'pi  \n   cli' },
  ];
  assert.deepEqual(
    searchQuickCommands(cards, ' PI ').map((item) => item.title),
    ['pi', 'Pi draft', 'check PI', '代码审查', 'test'],
  );
  assert.deepEqual(searchQuickCommands(cards, 'Pi CLI'), [cards[4]]);
  assert.deepEqual(searchQuickCommands(cards, '界'.repeat(683)), []);
  assert.equal(quickCommandSize('terminal-command', 'a'.repeat(4001)).max, 4000);
  const body = '中文🙂\n';
  assert.equal(quickCommandSize('agent-prompt', body).used, Buffer.byteLength(JSON.stringify([{ type: 'text', text: body }])));
  assert.equal(terminalCommandLine(' pwd\r\n\n echo 1\recho 2\n'), 'pwd; echo 1; echo 2');
  assert.equal(terminalCommandLine('  echo 1'), '  echo 1');
});

test('终端就绪后只写一次，输入抢占、切走或超时取消待执行命令', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let ready = false,
    writes = 0,
    missed = 0;
  const launch = () =>
    startShellCommand(
      () => ready,
      async () => {
        writes++;
      },
      () => {
        missed++;
      },
    );
  const run = launch();
  run.rendered();
  t.mock.timers.tick(300);
  assert.equal(writes, 0);
  ready = true;
  run.rendered();
  run.rendered();
  t.mock.timers.tick(150);
  run.rendered();
  run.interrupt();
  t.mock.timers.tick(9000);
  assert.equal(writes, 1);
  assert.equal(missed, 0);
  const manual = launch();
  manual.rendered();
  manual.interrupt();
  manual.interrupt();
  const away = launch();
  away.rendered();
  away.cancel();
  const failed = launch();
  ready = false;
  failed.rendered();
  t.mock.timers.tick(9000);
  ready = true;
  failed.rendered();
  t.mock.timers.tick(9000);
  assert.equal(writes, 1);
  assert.equal(missed, 2);
  const error = startShellCommand(
    () => true,
    async () => {
      throw new Error('stopped');
    },
    () => {
      missed++;
    },
  );
  error.rendered();
  t.mock.timers.tick(150);
  await Promise.resolve();
  assert.equal(missed, 3);
});
