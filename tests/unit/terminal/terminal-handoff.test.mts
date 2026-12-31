import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasAgentComposer,
  startTerminalHandoff,
  startupChoice,
  terminalChoiceKeys,
  terminalPromptText,
  type ComposerScreen,
} from '../../../src/chat/features/terminal/lib/terminal-handoff.ts';
import type { AgentId } from '../../../src/chat/types.ts';

const ready: Record<AgentId, string[]> = {
  claude: ['❯\u00a0'],
  codex: ['› Ask something', '  model · cwd'],
  opencode: ['Build · Model', '╹'],
  antigravity: ['────────────', '>', '────────────'],
  pi: ['Pi TUI'],
  cursor: ['Cursor Agent'],
};
const prompt = '请基于 Claude 的历史继续。\n中文🙂';

test('六种终端只在支持粘贴的输入区就绪后接收交接内容', () => {
  for (const agent of Object.keys(ready) as AgentId[]) {
    const state = { alternate: true, bracketedPaste: true, rows: ready[agent] };
    assert(hasAgentComposer(agent, state));
    assert(!hasAgentComposer(agent, { ...state, bracketedPaste: false }));
    assert(!hasAgentComposer(agent, { ...state, rows: [...state.rows, 'Do you trust this folder?'] }));
  }
  const frame = { alternate: true, bracketedPaste: true };
  assert(!hasAgentComposer('codex', { ...frame, rows: ['› loading'] }));
  assert(!hasAgentComposer('claude', { ...frame, rows: ['❯ 1. Yes'] }));
  assert(!hasAgentComposer('opencode', { ...frame, rows: ['╹', 'tab · foo'] }));
  assert(!hasAgentComposer('antigravity', { ...frame, rows: ['alt+] chat │ ? for shortcuts'] }));
  assert.equal(terminalPromptText('A\r\nB\t🙂\x1b[201~\x03\x9bC\u0000'), 'A\nB  🙂[201~C');
});

test('输入回显后只提交一次，Claude 只粘贴为草稿，Pi 可识别折叠长文本', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const agent of Object.keys(ready) as AgentId[]) {
    const screen: ComposerScreen = { bracketedPaste: true, alternate: true, rows: ready[agent] };
    const writes: string[] = [],
      events: string[] = [];
    const delivery = startTerminalHandoff({
      agent,
      prompt,
      screen: () => screen,
      write: async (data) => {
        writes.push(data);
      },
      complete: (result) => events.push(result),
    });
    delivery.rendered();
    t.mock.timers.tick(500);
    await Promise.resolve();
    assert.deepEqual(writes, ['\x1b[200~' + prompt + '\x1b[201~']);
    t.mock.timers.tick(500);
    await Promise.resolve();
    assert.equal(writes.length, 1);
    screen.rows = [
      ...ready[agent],
      agent === 'codex' ? '› [Pasted Content 1501 chars]' : agent === 'pi' ? '[paste #1 +24 lines]' : agent === 'opencode' ? '[Pasted ~20 lines]' : prompt,
    ];
    delivery.rendered();
    t.mock.timers.tick(150);
    await Promise.resolve();
    delivery.rendered();
    t.mock.timers.tick(23000);
    await Promise.resolve();
    assert.deepEqual(events, agent === 'claude' ? ['draft'] : ['submitted'], agent);
    assert.deepEqual(writes.slice(1), agent === 'claude' ? [] : ['\r']);
  }
});

test('用户输入、弹出确认框、就绪超时、退出和切换窗格时都不自动回车', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['manual', 'dialog', 'timeout', 'exit', 'closed', 'no-echo', 'old-echo', 'write-error']) {
    const frame = { bracketedPaste: mode !== 'timeout', alternate: true, rows: [...ready.codex] };
    if (mode === 'old-echo') frame.rows.push('[Pasted text #1]');
    const writes: string[] = [],
      results: string[] = [];
    const d = startTerminalHandoff({
      agent: 'codex',
      prompt,
      screen: () => (mode === 'exit' ? null : frame),
      write: async (data) => {
        if (mode === 'write-error') throw new Error('已关闭');
        writes.push(data);
      },
      complete: (r) => results.push(r),
    });
    d.rendered();
    if (mode === 'closed') d.cancel();
    if (mode === 'manual') d.interrupt();
    t.mock.timers.tick(150);
    await Promise.resolve();
    if (mode === 'dialog') frame.rows.push('› [Pasted Content 1501 chars]', 'Do you trust this folder?');
    d.rendered();
    t.mock.timers.tick(21_000);
    await Promise.resolve();
    assert(!writes.includes('\r'), mode);
    assert.equal(writes.length, ['dialog', 'no-echo', 'old-echo'].includes(mode) ? 1 : 0, mode);
    assert.deepEqual(results, mode === 'closed' ? [] : ['manual'], mode);
  }
});

test('Claude 启动引导只能手动选择，不把选择指针当作已就绪的输入框',()=>{
  const menu=['Choose the text style that looks best with your terminal','❯ ✔ Auto (match terminal)','Dark mode','Light mode','↑/↓ to navigate · enter to continue · ctrl+t to disable highlighting',''];
  assert.equal(startupChoice('claude',menu.join('\n')),true);
  assert.equal(hasAgentComposer('claude',{bracketedPaste:true,alternate:false,rows:menu}),false);
  assert.equal(startupChoice('pi',menu.join('\n')),false);
  assert.equal(startupChoice('claude','Use enter to continue.\n❯ '),false);
  assert.equal(startupChoice('claude','↑/↓ to navigate · enter to continue'),false);
});

test('终端只展示实际选择区的数字按键，排除安全说明',()=>{
  assert.deepEqual(terminalChoiceKeys('Security notes\n1. Read this\n2. Be careful\nEnter to continue'),[]);
  assert.deepEqual(terminalChoiceKeys('4. history\nSelect an option\n   1. allow\n❯  2. deny\nEnter to select'),['1','2']);
  assert.deepEqual(terminalChoiceKeys('Continue? [y/n]'),['y','n']);
});
