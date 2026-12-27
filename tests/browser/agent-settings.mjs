import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from './support/preview.mjs';

function desktop() {
  const project = { path: '/example/project', name: 'project', branch: 'main' };
  const workspace = { ...project, recent: [project], files: [], changes: [], branches: [], detached: false };
  const models = ['pi', 'claude', 'codex', 'cursor', 'opencode'].map((agent) => ({
    agent,
    value: agent + '-test',
    label: agent + '-test',
    default: true,
    efforts: [],
    defaultEffort: '',
    fast: false,
    contextWindow: 8192,
  }));
  const rows = ['pi', 'claude', 'codex', 'antigravity', 'cursor'].map((agent) => ({
    agent,
    path: agent === 'antigravity' ? '' : '/usr/local/bin/' + agent,
    version: agent === 'antigravity' ? '' : agent === 'claude' ? '2.1.348' : '1.2.3',
    latest: agent === 'claude' ? '2.1.358' : '1.2.3',
    updateAvailable: ['claude', 'cursor'].includes(agent),
    updateCommand: agent + ' update',
    manual: false,
    problem: '',
  }));
  window.calls = [];
  window.mygo = {
    on: () => () => {},
    channel: (listener) => ({ listener }),
    async callWith(method, args) {
      const key = method.replace('AppService.', '');
      window.calls.push([key, ...args]);
      switch (key) {
        case 'RemoteService.WindowHost':
          return { device: { name: 'Office', os: 'darwin', id: 'host' }, connected: true, via: 'relay' };
        case 'RemoteService.Call': {
          const [name, encoded] = args;
          const result = await window.mygo.callWith(name[0].toUpperCase() + name.slice(1), JSON.parse(encoded));
          return JSON.stringify(result);
        }
        case 'Workspace':
        case 'WorkspaceDetails':
        case 'SelectWorkspace':
          return workspace;
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'ListWorktrees':
          return { repositoryPath: project.path, rootPath: project.path, worktrees: [], branches: [] };
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        case 'Catalog':
          return { models, unavailable: ['cursor', 'opencode'] };
        case 'SlashCommands':
          return { agent: args[0], commands: [], skills: [] };
        case 'CheckAgentCLIs':
          return rows.map((row) => (args[0] ? { ...row } : { ...row, latest: '', updateAvailable: false }));
        case 'UpdateAgentCLI': {
          if (window.noUpgrade) {
            const row = rows.find((r) => r.agent === args[0]);
            return { ...row, latest: row.version, updateAvailable: false };
          }
          if (window.calls.filter(([name]) => name === key).length === 1) throw Error('更新失败，请稍后重试');
          const row = rows.find((r) => r.agent === args[0]);
          row.version = row.latest;
          row.updateAvailable = false;
          return { ...row };
        }
        case 'TerminalStart':
          return { id: 'fake-pty', command: args[0].agent, title: '终端' };
        case 'TerminalAttach':
          return new Promise(() => {});
        default:
          return [];
      }
    },
  };
}
async function open(t, remote = false) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop);
  await page.goto(url + (remote ? '?remote=host&hostOS=darwin&hostName=Office' : ''));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const settings = async () => {
    await page.locator('[data-app-rail-item="account"]').click();
    await page.getByRole('menuitem', { name: /^设置/ }).first().click();
    await page.locator('[data-settings-nav="agents"]').click();
    await page.locator('[data-agent-settings="pi"]').waitFor();
  };
  return { page, button, settings };
}

test('CLI 更新显示更高版本，失败可重试，更新成功移除提示', async (t) => {
  const { page, button } = await open(t);
  const indicator = button('CLI 更新，1 个可用');
  await indicator.click();
  const panel = page.getByRole('dialog', { name: 'CLI 更新' });
  assert.match(await panel.innerText(), /Claude Code/);
  assert.match(await panel.innerText(), /→ 2.1.358/);
  if (process.env.AGENT_SHOTS) await page.screenshot({ animations: 'disabled', path: process.env.AGENT_SHOTS + '/update.png' });
  await button('更新 Claude').click();
  await panel.getByText('更新失败，请稍后重试').waitFor();
  await button('更新 Claude').click();
  await indicator.waitFor({ state: 'detached' });
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter(([name]) => name === 'UpdateAgentCLI')),
    Array(2).fill(['UpdateAgentCLI', 'claude', '2.1.348']),
  );
});

test('重新检查后没有可用更新时清除过期提醒，不显示更新成功', async (t) => {
  const { page, button } = await open(t);
  const indicator = button('CLI 更新，1 个可用');
  await indicator.click();
  await page.evaluate(() => (window.noUpgrade = true));
  await button('更新 Claude').click();
  await indicator.waitFor({ state: 'detached' });
  await page.getByText('Claude 当前没有可用更新', { exact: true }).first().waitFor();
  assert.equal(await page.getByText(/已更新至/).count(), 0);
});

test('远程主机只显示可复制的更新命令，关闭弹窗不会执行更新', async (t) => {
  const { page, button } = await open(t, true);
  await button('CLI 更新，1 个可用').click();
  const panel = page.getByRole('dialog', { name: 'CLI 更新' });
  assert.match(await panel.innerText(), /Office/);
  assert.equal(await button('复制更新命令').getAttribute('title'), 'claude update');
  assert.equal(await button('更新 Claude').count(), 0);
  await button('关闭 CLI 更新').click();
  await panel.waitFor({ state: 'hidden' });
  const calls = await page.evaluate(() => window.calls);
  assert.ok(calls.some(([name, method]) => name === 'RemoteService.Call' && method === 'checkAgentCLIs'));
  assert.ok(!calls.some(([name]) => name === 'UpdateAgentCLI'));
});

test('智能体设置过滤旧智能体并将打开方式和权限应用到终端', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  assert.deepEqual(await page.locator('[data-agent-settings]').evaluateAll((rows) => rows.map((r) => r.dataset.agentSettings)), [
    'pi',
    'claude',
    'codex',
    'antigravity',
  ]);
  assert.doesNotMatch(await page.locator('[data-settings-page]').innerText(), /Cursor|OpenCode/i);
  if (process.env.AGENT_SHOTS) await page.screenshot({ path: process.env.AGENT_SHOTS + '/top.png' });
  await page.getByText('每个智能体自己的 CLI').click();
  await button('按智能体选择').click();
  if (process.env.AGENT_SHOTS) await page.screenshot({ path: process.env.AGENT_SHOTS + '/list.png' });
  await button('安装 Antigravity').click();
  await page.getByText(/antigravity.google\/cli\/install/).waitFor();
  await button('安装 Antigravity').click();
  await page.getByRole('switch', { name: '启用 Codex' }).click();
  await page.getByRole('group', { name: 'Pi 打开方式', exact: true }).getByText('聊天').click();
  await button('Claude 详情').click();
  await page.getByRole('combobox', { name: 'Claude 权限' }).click();
  await page.getByRole('option', { name: '接受编辑' }).click();
  await page.getByRole('textbox', { name: 'Claude 终端启动参数' }).fill('--verbose');
  await button('Claude 更多操作').click();
  await page.getByRole('menuitem', { name: '设为默认智能体' }).click();
  await button('关闭设置').click();
  await page.reload();
  await button('新标签页').click();
  const rows = page.locator('[data-agent-launch-row]');
  await rows.first().waitFor();
  assert.deepEqual(await rows.allTextContents(), ['Pi', 'Claude']);
  await button('新建 Claude 智能体').click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'TerminalStart'));
  const request = await page.evaluate(() => window.calls.find(([method]) => method === 'TerminalStart')[1]);
  assert.equal(request.agent, 'claude');
  assert.equal(request.agentArgs, '--verbose --permission-mode acceptEdits');
  assert.equal(request.command, '');
  await button('新标签页').click();
  await rows.filter({ hasText: 'Pi' }).click();
  await page.locator('[data-active-kind="chat"]').waitFor();
});

test('更改默认权限后预览立即更新，重新打开应用仍保留请求批准', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  const permission = page.getByRole('combobox', { name: '新智能体权限', exact: true });
  const preview = page.getByRole('radiogroup', { name: '智能体打开方式' });
  assert.equal(await permission.innerText(), '完全访问');
  await permission.click();
  await page.getByRole('option', { name: '请求批准', exact: true }).click();
  assert.match(await preview.innerText(), /请求批准/);
  await button('Claude 更多操作').click();
  await page.getByRole('menuitem', { name: '设为默认智能体' }).click();
  await button('关闭设置').click();
  await page.reload();
  await button('权限 请求批准').waitFor();
  await settings();
  assert.equal(await permission.innerText(), '请求批准');
  await button('Pi 详情').click();
  await page.getByText(/新聊天仅可读取文件/).waitFor();
});

test('关闭定时检查后仍支持手动刷新 CLI 和模型', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await page.getByRole('switch', { name: '自动检查 CLI 更新' }).click();
  await button('CLI 更新，1 个可用').waitFor({ state: 'detached' });
  await button('刷新安装状态、版本和模型').click();
  await button('CLI 更新，1 个可用').waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls
        .filter(([name]) => name === 'CheckAgentCLIs')
        .slice(-2)
        .map((row) => row[1]),
    ),
    [false, true],
  );
});

test('手动选择请求批准后新建的终端不会跳过审批', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await page.getByRole('combobox', { name: '新智能体权限' }).click();
  await page.getByRole('option', { name: '请求批准', exact: true }).click();
  await page.getByText('每个智能体自己的 CLI').click();
  await button('关闭设置').click();
  await page.reload();
  await button('新标签页').click();
  await page.locator('[data-agent-launch-row]').filter({ hasText: 'Claude' }).click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'TerminalStart'));
  const request = await page.evaluate(() => window.calls.find(([method]) => method === 'TerminalStart')[1]);
  assert.equal(request.agent, 'claude');
  assert.equal(request.agentArgs, '--permission-mode default');
});

test('分栏使用单个智能体的终端设置，禁用后不再显示更新提示', async (t) => {
  const { page, button, settings } = await open(t);
  await settings();
  await page.getByRole('group', { name: 'Claude 打开方式', exact: true }).getByText('CLI').click();
  await button('Claude 更多操作').click();
  await page.getByRole('menuitem', { name: '设为默认智能体' }).click();
  await button('关闭设置').click();
  await button('向右拆分').click();
  await page.locator('[data-split-pane-landing]').getByText('新建 Claude 智能体').click();
  await page.waitForFunction(() => window.calls.some(([method]) => method === 'TerminalStart'));
  const request = await page.evaluate(() => window.calls.find(([method]) => method === 'TerminalStart')[1]);
  assert.equal(request.agent, 'claude');
  assert.equal(request.agentArgs, '--dangerously-skip-permissions');
  await settings();
  await page.getByRole('switch', { name: '启用 Claude' }).click();
  await button('CLI 更新，1 个可用').waitFor({ state: 'detached' });
  assert.match(await page.getByRole('combobox', { name: '默认智能体', exact: true }).innerText(), /Pi/);
});
