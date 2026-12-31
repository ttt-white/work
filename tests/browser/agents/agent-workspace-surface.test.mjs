import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';

const activeChat = '[data-active-group][data-active-kind="chat"]';
const activeTerminal = '[data-active-group][data-active-kind="terminal"]';
const editor = '[data-active-group] [data-native-chat-prompt-editor]';

async function open(t, agentPrefs, { conversation, models = true, agent = 'claude', native = false } = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent, leftSidebarView: 'workspaces' });
  await page.addInitScript(
    ({ agentPrefs, conversation, models, agent, native }) => {
      const key = 'work-shell-preferences';
      const prefs = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...prefs, agentPrefs }));
      if (conversation) localStorage.setItem('work:conversations:v1', JSON.stringify(conversation));
      window.terminalRequests = [];
      const call = window.mygo.callWith;
      window.mygo.callWith = async (method, args, options) => {
        switch (method.replace('AppService.', '')) {
          case 'Chat':
            if (native) {
              window.requests.push(args[0]);
              args[1].listener({
                session: { agent, id: 'native-session', workspace: args[0].path, profile: '/profile/' + agent },
              });
              args[1].listener({
                models: {
                  agent,
                  current: 'real-model',
                  models: [
                    {
                      agent,
                      value: 'real-model',
                      label: '真实会话模型',
                      default: true,
                      efforts: ['high'],
                      defaultEffort: 'high',
                      fast: false,
                    },
                  ],
                },
              });
              args[1].listener({ delta: '本轮完成' });
              return { usage: { tokens: 5, window: 8192 } };
            }
            break;
          case 'Catalog':
            if (native) return { models: [], unavailable: [], agents: [{ agent, state: 'session', chat: true }] };
            if (!models) return { models: [], unavailable: ['claude'] };
            if (Array.isArray(models))
              return {
                models: models.map((agent) => ({ agent, value: agent, label: agent, default: true, efforts: [] })),
                unavailable: ['claude'],
              };
            break;
          case 'CheckAgentCLIs':
            return (native ? [agent] : ['pi', 'claude', 'codex', 'antigravity']).map((agent) => ({
              agent,
              path: '/usr/local/bin/' + agent,
              version: '1.2.3',
              latest: '1.2.3',
              updateAvailable: false,
              updateCommand: '',
              manual: false,
              problem: '',
            }));
          case 'TerminalStart':
            window.terminalRequests.push(args[0]);
            return { id: 'pty-' + window.terminalRequests.length, command: args[0].agent, title: '终端' };
          case 'TerminalAttach':
            return new Promise(() => {});
        }
        return call(method, args, options);
      };
    },
    { agentPrefs, conversation, models, agent, native },
  );
  await page.goto(url);
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  return page;
}

test('全局 CLI 设置用于工作区首次打开、重新加载和切换工作区，未登录也能启动', async (t) => {
  const page = await open(t, { surface: 'terminal' }, { models: false });
  for (const path of ['/alpha', '/beta']) {
    if (path === '/beta') await openWorkspace(page, 'beta');
    await page.locator(activeTerminal).waitFor();
    await page.waitForFunction((path) => window.terminalRequests.some((req) => req.workspacePath === path), path);
    const req = await page.evaluate((path) => window.terminalRequests.find((req) => req.workspacePath === path), path);
    assert.equal(req.agent, 'claude');
    assert.equal(req.agentArgs, '--dangerously-skip-permissions');
    assert.equal(req.command, '');
  }
  await page.reload();
  await page.locator(activeTerminal).waitFor();
  await page.waitForFunction(() => window.terminalRequests.length === 1);
});

for (const [surface, override] of [
  ['chat', 'terminal'],
  ['terminal', 'chat'],
]) {
  test(`工作区打开尊重单个智能体的 ${override} 覆盖全局 ${surface}`, async (t) => {
    const page = await open(t, {
      surface,
      overrides: { claude: { surface: override, args: '--verbose', permission: 'accept-edits' } },
    });
    for (const name of ['alpha', 'beta']) {
      if (name === 'beta') await openWorkspace(page, name);
      await page.locator(override === 'terminal' ? activeTerminal : activeChat).waitFor();
      if (override === 'terminal') {
        await page.waitForFunction((path) => window.terminalRequests.some((req) => req.workspacePath === path), '/' + name);
        const req = await page.evaluate(() => window.terminalRequests.at(-1));
        assert.equal(req.agent, 'claude');
        assert.equal(req.agentArgs, '--verbose --permission-mode acceptEdits');
      } else {
        assert.deepEqual(await page.evaluate(() => window.terminalRequests), []);
      }
    }
  });
}

test('修改打开方式后新工作区使用 CLI，返回已有聊天保留草稿', async (t) => {
  const page = await open(t, { surface: 'chat' });
  await page.locator(editor).fill('保留这份草稿');
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="agents"]').click();
  await page.getByText('每个智能体自己的 CLI', { exact: true }).click();
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await openWorkspace(page, 'beta');
  await page.locator(activeTerminal).waitFor();
  await openWorkspace(page, 'alpha');
  await page.locator(activeChat).waitFor();
  assert.equal(await page.locator(editor).innerText(), '保留这份草稿');
});

test('默认 CLI 智能体未读到聊天模型时，不会被其他智能体替换', async (t) => {
  const page = await open(t, { surface: 'terminal' }, { models: ['pi'] });
  await page.locator(activeTerminal).waitFor();
  await page.waitForFunction(() => window.terminalRequests.length === 1);
  assert.equal(await page.evaluate(() => window.terminalRequests[0].agent), 'claude');
});

test('CLI 默认打开方式保留重新加载时恢复的聊天草稿', async (t) => {
  const page = await open(t, { surface: 'chat' });
  await page.locator(editor).fill('重新加载后需要找回的草稿');
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="agents"]').click();
  await page.getByText('每个智能体自己的 CLI', { exact: true }).click();
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  const prefs = await page.evaluate(() => localStorage.getItem('work-shell-preferences'));
  await page.addInitScript((prefs) => localStorage.setItem('work-shell-preferences', prefs), prefs);
  await page.reload();
  await page.locator(activeChat).waitFor();
  assert.equal(await page.locator(editor).innerText(), '重新加载后需要找回的草稿');
  assert.deepEqual(await page.evaluate(() => window.terminalRequests), []);
});

test('全局 CLI 设置保留恢复的聊天记录，其他工作区按 CLI 打开', async (t) => {
  const message = { id: 'saved-message', role: 'assistant', timestamp: 1790000000000, markdown: '已有会话保留在聊天中' };
  const page = await open(
    t,
    { surface: 'terminal' },
    {
      conversation: {
        workspacePath: '/alpha',
        activeTabId: 'saved-chat',
        tabs: [{ id: 'saved-chat', activeAgent: 'claude', messages: [message] }],
      },
    },
  );
  await page.locator(activeChat).waitFor();
  await page.getByText(message.markdown, { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.terminalRequests), []);
  await openWorkspace(page, 'beta');
  await page.locator(activeTerminal).waitFor();
});

test('会话内模型发现允许首次发送，原生会话引用在重载后恢复且不重复发送旧上下文', async (t) => {
  const page = await open(t, { surface: 'chat' }, { agent: 'hermes', native: true });
  const prompt = page.locator(editor);
  await page.locator(activeChat).waitFor();
  await prompt.fill('第一轮内容');
  await prompt.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await page.getByText('本轮完成', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.requests[0].model), '');
  await prompt.fill('第二轮内容');
  await prompt.press('Enter');
  await page.waitForFunction(() => window.requests.length === 2);
  const second = await page.evaluate(() => window.requests[1]);
  assert.equal(second.agentSession.id, 'native-session');
  assert.equal(second.model, 'real-model');
  assert.doesNotMatch(second.prompt, /第一轮内容/);
  await page.reload();
  await page.locator(activeChat).waitFor();
  await prompt.fill('重载后继续');
  await prompt.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  assert.equal(await page.evaluate(() => window.requests[0].agentSession.id), 'native-session');
});
