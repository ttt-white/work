import assert from 'node:assert/strict';
import test from 'node:test';
import xterm from '@xterm/xterm';
import { composerMatches, composerScreen, startTerminalHandoff, type ComposerScreen } from '../../../src/chat/features/terminal/lib/terminal-handoff.ts';

const frame = (rows: string[]): ComposerScreen => ({ rows, bracketedPaste: true, alternate: true });
const task = '核对当前更改';
const prompts = {
  codex: (value: string) => ['› ' + value, '  model · cwd'],
  claude: (value: string) => ['❯\u00a0' + value],
  pi: (value: string) => ['Pi TUI', '> ' + value],
};

test('复用终端先等草稿清空，粘贴后只允许本次输入，Claude 也不能补交混合内容', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const id of ['codex', 'claude', 'pi'] as const) {
    for (const mode of ['blocked', 'additional', 'clear', 'dialog', 'unknown', 'cancel', 'paste chip']) {
      const rows = prompts[id];
      let screen = frame(rows('用户未发送文本'));
      const writes: string[] = [];
      const states: string[] = [];
      const delivery = startTerminalHandoff({
        agent: id, guarded: true, prompt: task, screen: () => screen,
        write: async (data) => { writes.push(data); },
        complete: (state) => { states.push(state); },
      });
      delivery.rendered();
      t.mock.timers.tick(550);
      await Promise.resolve();
      assert.deepEqual(writes, [], id);
      if (mode !== 'blocked') {
        screen = frame(mode === 'unknown' ? ['moving screen'] : rows(''));
        delivery.rendered();
        t.mock.timers.tick(550);
        await Promise.resolve();
        if (mode !== 'unknown') {
          assert.deepEqual(writes, ['\x1b[200~' + task + '\x1b[201~']);
          screen = frame(rows(mode === 'paste chip' ? '[Pasted Content 1501 chars]' : task));
          delivery.rendered();
          t.mock.timers.tick(25);
          if (mode === 'additional') screen = frame(rows(task + '后续输入'));
          if (mode === 'dialog') screen.rows.push('Allow once?');
          if (mode === 'cancel') delivery.cancel();
          delivery.rendered();
          t.mock.timers.tick(200);
          await Promise.resolve();
        }
      }
      t.mock.timers.tick(22_000);
      await Promise.resolve();
      const ok = mode === 'clear' || mode === 'paste chip';
      assert.deepEqual(states, mode === 'cancel' ? [] : [ok ? (id === 'claude' ? 'draft' : 'submitted') : 'manual'], id+mode);
      assert.equal(writes.filter((data) => data === '\r').length, ok && id !== 'claude' ? 1 : 0, id+mode);
      if (mode === 'blocked' || mode === 'unknown') assert.deepEqual(writes, []);
    }
  }
});

test('实际 xterm 光标区分灰色建议、光标右侧草稿、多行输入与旧回显', async () => {
  const term = new xterm.Terminal({ cols: 120, rows: 34 });
  const draw = async (text: string) => {
    await new Promise<void>((resolve) => term.write('\x1b[?2004h\x1b[2J\x1b[H'+text, resolve));
    return composerScreen(term);
  };
  try {
    const codex = (s: string) => '› ' + s + '\r\n  model · cwd\x1b[1;3H';
    assert(composerMatches('codex', await draw(codex('\x1b[2mAsk a follow-up question\x1b[0m')), ''));
    assert(!composerMatches('codex', await draw(codex('用户文字')), ''));
    assert(!composerMatches('codex', await draw(codex('[Pasted Content 1501 chars] 和草稿')), task));
    assert(!composerMatches('codex', await draw('› '+task+'\r\n› \r\nmodel · cwd\x1b[2;3H'),task));
    assert(composerMatches('pi',await draw('────────\r\n\r\n────────\x1b[2;1H'),''));
    assert(!composerMatches('pi',await draw('────────\r\n第一行\r\n\r\n────────\x1b[3;1H'),''));
    assert(!composerMatches('claude',await draw('❯\u00a0草稿\r\n────────\x1b[1;3H'),''));
    assert(composerMatches('claude',await draw('❯\u00a0[Pasted text #1 +20 lines]\r\n────────\x1b[1;28H'),task));
  } finally { term.dispose(); }
});
