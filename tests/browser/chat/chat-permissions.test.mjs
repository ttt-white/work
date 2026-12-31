import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

function desktop({ saved, agentPrefs } = {}) {
  const project = { path: '/example/project', name: 'project', branch: 'main' };
  const workspace = { ...project, recent: [project], changes: [], files: [], branches: [], detached: false };
  localStorage.setItem('work-shell-preferences', JSON.stringify({ defaultAgent: 'claude', theme: 'light', agentPrefs }));
  if (saved) {
    localStorage.setItem(
      'work:window-transfer:test',
      JSON.stringify({
        workspacePath: project.path,
        activeTabId: 'saved',
        tabs: [{ id: 'saved', messages: [], ...saved }],
      }),
    );
  }
  const names = {
    claude: 'MiniMax M3 (1M context)',
    codex: 'gpt-6.3-astra',
    opencode: 'Open demo',
    cursor: 'Cursor demo',
    antigravity: 'AG demo',
    pi: 'Pi demo',
  };
  const models = Object.entries(names).map(([agent, label]) => ({
    agent,
    label,
    value: 'same-gateway-model',
    default: true,
    efforts: ['high', 'xhigh'],
    defaultEffort: agent === 'codex' ? 'xhigh' : 'high',
    fast: false,
    contextWindow: 32000,
  }));
  window.sent = [];
  window.decisions = [];
  let done, emit;
  window.mygo = {
    on: () => () => {},
    channel: (listener) => ({ listener }),
    async callWith(method, args) {
      switch (method.replace('AppService.', '')) {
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
          return { models, unavailable: [] };
        case 'SessionHistoryDepth':
          return Object.keys(names).map((agent) => ({
            id: agent + '-history',
            agent,
            title: names[agent],
            firstPrompt: '历史提问',
            preview: '历史提问',
            previewRole: 'user',
            messages: [{ role: 'user', text: '历史提问' }],
            messageCount: 1,
            model: 'same-gateway-model',
            projectPath: project.path,
            projectName: project.name,
            filePath: '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }));
        case 'SlashCommands':
          return { agent: args[0], commands: [], skills: [] };
        case 'Chat': {
          const [request, output] = args;
          window.sent.push(request);
          emit = output.listener;
          if (request.prompt.endsWith('等待审批')) {
            window.emitApproval = emit;
            emit({ approval: { id: 'demo', title: '运行命令', detail: 'echo hello' } });
            await new Promise((resolve) => {
              done = resolve;
            });
            if (request.prompt.endsWith('连续等待审批')) {
              emit({ approval: { id: 'second', title: '修改文件', detail: 'test.md' } });
              emit({ approvalResolved: 'demo' });
              await new Promise((resolve) => {
                done = resolve;
              });
            }
          }
          emit({ delta: '测试完成' });
          return { usage: { tokens: 20, window: 32000 } };
        }
        case 'ResolveTurnApproval':
          window.decisions.push(args);
          emit({ approvalResolved: args[0] });
          done();
          return;
        default:
          return [];
      }
    },
  };
}

async function open(t, saved = null, agentPrefs = null) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { saved, agentPrefs });
  await page.goto(url + (saved ? '?transfer=test&project=/example/project' : ''));
  const active = page.locator('[data-active-group]');
  const model = active.locator('[data-native-chat-model-picker]:visible');
  await model.waitFor();
  const picker = active.getByRole('button', { name: /^权限 / });
  const changeAgent = async (agent) => {
    await model.click();
    await page.getByRole('tab', { name: agent, exact: true }).click();
    await page.locator('[data-agent-launch-picker] [cmdk-item]').first().click();
    await page.keyboard.press('Escape');
    await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
  };
  const show = async (expected, selected) => {
    await picker.click();
    const entries = page.getByRole('menuitemradio');
    await entries.first().waitFor();
    assert.deepEqual(await entries.evaluateAll((items) => items.map((i) => i.innerText.trim())), expected);
    assert.equal(await page.locator('[role="menuitemradio"][aria-checked="true"]').innerText(), selected);
    assert.equal(await entries.last().locator('.text-status-warning-text').innerText(), '完全访问');
    assert.equal(await picker.locator('.text-status-warning-text').count(), 0);
  };
  const choose = (name) => page.getByRole('menuitemradio', { name, exact: true }).click();
  const enter = async (text) => {
    const editor = active.locator('[data-native-chat-prompt-editor]:visible');
    await editor.fill(text);
    await editor.press('Enter');
  };
  return { page, model, picker, changeAgent, show, choose, enter };
}

const four = ['请求批准', '接受编辑', '替我批准', '完全访问'];
const three = ['请求批准', '替我批准', '完全访问'];
const two = ['请求批准', '完全访问'];

test('未设置权限时五个智能体直接以完全访问发送，Pi 不显示审批选项', async (t) => {
  const { page, picker, changeAgent, show, enter } = await open(t);
  for (const name of ['Claude', 'Codex', 'Antigravity', 'OpenCode', 'Pi']) {
    if (name !== 'Claude') await changeAgent(name);
    if (name === 'Pi') {
      assert.equal(await picker.count(), 0);
    } else {
      await show(name === 'Codex' ? three : name === 'OpenCode' ? two : four, '完全访问');
      await page.keyboard.press('Escape');
    }
    const prompt = '默认权限 ' + name;
    await enter(prompt);
    await page.waitForFunction((text) => window.sent.at(-1)?.prompt.endsWith(text), prompt);
    const request = await page.evaluate(() => window.sent.at(-1));
    assert.equal(request.agent, name.toLowerCase());
    assert.equal(request.permissionMode, 'full-access');
    assert.equal(request.allowEdits, undefined);
  }
});

test('桌面连续提问提供手机所需的可见历史和前一条回复标识', async (t) => {
  const { page, enter } = await open(t);
  await enter('第一轮是什么');
  await page.getByText('测试完成', { exact: true }).first().waitFor();
  await enter('继续上一个问题');
  await page.waitForFunction(() => window.sent.length === 2);
  const [first, next] = await page.evaluate(() => window.sent);
  assert.ok(first.messageId);
  assert.equal(next.previousMessageId, first.messageId);
  assert.equal(next.tabId, first.tabId);
  assert.equal(next.displayPrompt, '继续上一个问题');
  assert.deepEqual(next.displayHistory, [
    { role: 'user', text: '第一轮是什么' },
    { role: 'assistant', text: '测试完成' },
  ]);
  assert.equal(next.history, undefined);
  assert.equal(next.prompt.match(/第一轮是什么/g)?.length, 1);
});

test('桌面恢复原 Codex 线程时手机能看到历史，模型仅收到当前请求', async (t) => {
  const codexResume = { threadId: '01945678-1234-7000-9000-123456789012', filePath: '/example/record.jsonl' };
  const { page, enter } = await open(t, {
    activeAgent: 'codex',
    sourceSessionId: 'codex:' + codexResume.threadId,
    codexResume,
    messages: [
      { id: 'user', role: 'user', markdown: '原会话问题', timestamp: Date.now() },
      { id: 'reply', role: 'assistant', agent: 'codex', markdown: '已完成上一步', timestamp: Date.now() },
    ],
  });
  await page.getByText('已完成上一步', { exact: true }).first().waitFor();
  await enter('继续原线程');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.deepEqual(request.resume, codexResume);
  assert.equal(request.history, undefined);
  assert.equal(request.prompt, '继续原线程');
  assert.deepEqual(request.displayHistory, [
    { role: 'user', text: '原会话问题' },
    { role: 'assistant', text: '已完成上一步' },
  ]);
});

test('远程窗口恢复原智能体的权限，审批只回到原主机且不重发消息', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content: `(${desktop.toString()})(); (${remote.toString()})();`,
  });
  function remote() {
    const local = window.mygo.callWith;
    const task = {
      kind: 'chat',
      id: 'pending-remote',
      startedAt: Date.now(),
      workspace: '/example/project',
      agent: 'antigravity',
      model: 'same-gateway-model',
      permissionMode: 'accept-edits',
      prompt: '远程项目的提问',
      done: false,
    };
    let reply;
    window.calls = [];
    window.mygo.callWith = async (method, args) => {
      window.calls.push(method);
      switch (method) {
        case 'RemoteService.WindowHost':
          return { device: { name: 'Office', os: 'darwin', id: 'host' }, connected: true, via: 'relay' };
        case 'RemoteService.Tasks':
          return [task];
        case 'RemoteService.ResumeTurn':
          args[1].listener({ approval: { id: 'remote-id', title: '运行命令', detail: 'echo remote' } });
          await new Promise((resolve) => {
            reply = resolve;
          });
          args[1].listener({ approvalResolved: 'remote-id', delta: '远程处理结束' });
          return { usage: { tokens: 1, window: 200 } };
        case 'RemoteService.Call': {
          const [name, data] = args;
          if (name === 'resolveTurnApproval') {
            window.decisions.push(JSON.parse(data));
            reply();
            return 'null';
          }
          return JSON.stringify(await local(name[0].toUpperCase() + name.slice(1), JSON.parse(data)));
        }
        default:
          return local(method, args);
      }
    };
  }
  await page.goto(url + '?remote=host&hostOS=darwin&hostName=Office');
  const approval = page.getByRole('region', { name: 'Antigravity 请求批准' });
  await approval.getByText('echo remote').waitFor();
  await page.getByRole('button', { name: '权限 接受编辑', exact: true }).waitFor();
  await approval.getByRole('button', { name: '拒绝' }).click();
  await approval.waitFor({ state: 'hidden' });
  await page.getByText('远程处理结束', { exact: true }).first().waitFor();
  const calls = await page.evaluate(() => window.calls);
  assert.equal(calls.filter((name) => name === 'RemoteService.ResumeTurn').length, 1);
  assert.ok(!calls.some((name) => ['AppService.ResolveTurnApproval', 'AppService.Chat', 'RemoteService.Chat'].includes(name)));
  assert.deepEqual(await page.evaluate(() => window.decisions), [['remote-id', false]]);
});

test('从历史记录打开新聊天使用记录所属的智能体，不继承当前聊天的完全访问权限', async (t) => {
  const { page, picker, show, choose, enter } = await open(t, null, { permission: 'ask' });
  // Keep the permission control visible as history opens additional panes.
  await page.setViewportSize({ width: 1740, height: 980 });
  await show(four, '请求批准');
  await choose('完全访问');
  await page.getByRole('tab', { name: '智能体会话历史' }).click();
  // The indexed local-log providers are a subset of the chat adapters.
  for (const agent of ['codex', 'antigravity', 'claude', 'pi']) {
    const row = page.locator('[data-vault-session="' + agent + '-history"]');
    await row.locator('.orca-vault-row-hit').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在新聊天中打开历史' }).click();
    if (agent === 'pi') {
      assert.equal(await picker.count(), 0);
    } else {
      await show(agent === 'codex' ? three : four, '请求批准');
      await choose('完全访问');
    }
    await enter('使用 ' + agent + ' 继续');
    await page.waitForFunction((id) => window.sent.at(-1)?.prompt.includes('使用 ' + id + ' 继续'), agent);
    const last = await page.evaluate(() => window.sent.at(-1));
    assert.equal(last.agent, agent);
    assert.equal(last.permissionMode, agent === 'pi' ? undefined : 'full-access');
  }
});

test('使用相同模型 ID 的五种智能体各自保留权限，旧适配器不会出现在启动列表', async (t) => {
  const { page, model, picker, changeAgent, show, choose, enter } = await open(t);
  await model.click();
  const rail = page.getByRole('tablist', { name: '智能体', exact: true });
  await rail.waitFor();
  assert.equal(await rail.getByRole('tab').count(), 5);
  assert.equal(await rail.getByRole('tab', { name: /Cursor/ }).count(), 0);
  assert.equal(await rail.getByRole('tab', { name: 'OpenCode', exact: true }).count(), 1);
  await page.keyboard.press('Escape');
  await rail.waitFor({ state: 'hidden' });
  await show(four, '完全访问');
  await choose('接受编辑');
  await changeAgent('Codex');
  await show(three, '完全访问');
  await choose('替我批准');
  await changeAgent('OpenCode');
  await show(two, '完全访问');
  await choose('请求批准');
  await changeAgent('Antigravity');
  await show(four, '完全访问');
  await choose('请求批准');
  await changeAgent('Pi');
  assert.equal(await picker.count(), 0);
  await changeAgent('Antigravity');
  await show(four, '请求批准');
  await page.keyboard.press('Escape');
  await changeAgent('Claude');
  await show(four, '接受编辑');
  await page.keyboard.press('Escape');
  await changeAgent('OpenCode');
  await show(two, '请求批准');
  await page.keyboard.press('Escape');
  await changeAgent('Codex');
  await show(three, '替我批准');
  await page.keyboard.press('Escape');
  await enter('检查所选权限');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.equal(request.agent, 'codex');
  assert.equal(request.permissionMode, 'auto');
  assert.equal(request.allowEdits, undefined);
});

test('旧窗口的授权不会迁移给其他智能体', async (t) => {
  const { page, picker, changeAgent, show, enter } = await open(t, {
    activeAgent: 'cursor',
    pendingSwitch: 'cursor',
    permissions: { cursor: 'full-access', opencode: 'full-access' },
    messages: [{ id: 'old', role: 'user', markdown: '保留旧记录', timestamp: Date.now() }],
  });
  await page.locator('[data-workbench-root]').getByText('保留旧记录', { exact: true }).first().waitFor();
  assert.equal(await picker.count(), 0);
  await enter('在 Pi 中继续');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.equal(request.agent, 'pi');
  assert.equal(request.permissionMode, undefined);
  assert.equal(request.allowEdits, undefined);
  await changeAgent('Codex');
  await show(three, '请求批准');
});

test('恢复旧窗口时保留有效的 OpenCode 切换意图，权限仅取自 OpenCode 自己的记录', async (t) => {
  const { page, show, enter } = await open(t, {
    activeAgent: 'cursor',
    pendingSwitch: 'opencode',
    permissions: { cursor: 'full-access' },
    messages: [{ id: 'old', role: 'user', markdown: '切换前的记录', timestamp: Date.now() }],
  });
  await show(two, '请求批准');
  await page.keyboard.press('Escape');
  await enter('继续使用 OpenCode');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.equal(request.agent, 'opencode');
  assert.equal(request.permissionMode, 'ask');
  assert.equal(request.allowEdits, undefined);
});

test('旧窗口缺少权限记录时不套用新聊天的完全访问设置', async (t) => {
  const { page, show, enter } = await open(t, { activeAgent: 'codex' });
  await show(three, '请求批准');
  await page.keyboard.press('Escape');
  await enter('从旧窗口继续');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.equal(request.permissionMode, 'ask');
  await enter('/new');
  await show(three, '完全访问');
});

test('设置页与输入框提供相同的权限，新设置仅在新聊天中生效', async (t) => {
  const { page, changeAgent, show, enter } = await open(t);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await changeAgent('Codex');
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="agents"]').click();
  assert.equal(await page.getByRole('combobox', { name: '新智能体权限' }).innerText(), '完全访问');
  assert.match(await page.getByRole('radiogroup', { name: '智能体打开方式' }).innerText(), /完全访问/);
  for (const [agent, expected] of [
    ['Pi', []],
    ['Claude', four],
    ['Antigravity', four],
    ['OpenCode', two],
    ['Codex', three],
  ]) {
    await button(agent + ' 详情').click();
    const input = page.getByRole('combobox', { name: agent + ' 权限', exact: true });
    if (!expected.length) {
      assert.equal(await input.count(), 0);
      continue;
    }
    await input.click();
    const options = page.getByRole('option');
    await options.first().waitFor();
    assert.deepEqual(await options.allInnerTexts(), ['跟随默认（完全访问）', ...expected]);
    if (agent === 'Codex') await options.getByText('替我批准', { exact: true }).click();
    else await page.keyboard.press('Escape');
  }
  await button('关闭设置').click();
  await show(three, '完全访问');
  await page.keyboard.press('Escape');
  await enter('/new');
  await show(three, '替我批准');
  await page.keyboard.press('Escape');
  await enter('使用新的默认权限');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.equal(request.agent, 'codex');
  assert.equal(request.permissionMode, 'auto');
});

test('新聊天应用各智能体的默认设置，Codex 不接受全局的接受编辑', async (t) => {
  const { page, changeAgent, show, choose, enter } = await open(t, null, {
    permission: 'accept-edits',
    overrides: { antigravity: { permission: 'auto' } },
  });
  await show(four, '接受编辑');
  await choose('完全访问');
  await changeAgent('Codex');
  await show(three, '请求批准');
  await choose('替我批准');
  await changeAgent('Antigravity');
  await show(four, '替我批准');
  await choose('请求批准');
  await enter('/new');
  await show(four, '替我批准');
  await page.keyboard.press('Escape');
  await changeAgent('Claude');
  await show(four, '接受编辑');
  await page.keyboard.press('Escape');
  await changeAgent('Codex');
  await show(three, '请求批准');
  await page.keyboard.press('Escape');
  await enter('重置后发送');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.equal(request.agent, 'codex');
  assert.equal(request.permissionMode, 'ask');
});

test('/new 恢复各智能体的默认完全访问，/clear 保留手动设置的权限', async (t) => {
  const { page, changeAgent, show, choose, enter } = await open(t);
  await show(four, '完全访问');
  await choose('接受编辑');
  await changeAgent('Codex');
  await show(three, '完全访问');
  await choose('请求批准');
  await enter('/clear');
  await show(three, '请求批准');
  await page.keyboard.press('Escape');
  await enter('/new');
  await show(three, '完全访问');
  await page.keyboard.press('Escape');
  await changeAgent('Claude');
  await show(four, '完全访问');
  assert.deepEqual(await page.evaluate(() => window.sent), []);
});

test('审批归属当前轮，修改权限只影响下一条，排队时保留发送快照', async (t) => {
  const { page, picker, show, choose, enter } = await open(t, null, { permission: 'ask' });
  await enter('等待审批');
  const approval = page.getByRole('region', { name: 'Claude 请求批准' });
  await approval.getByText('echo hello').waitFor();
  await show(four, '请求批准');
  await choose('接受编辑');
  assert.match(await picker.getAttribute('aria-label'), /接受编辑.*下一条.*请求批准/);
  await enter('第二条消息');
  await show(four, '接受编辑');
  await choose('完全访问');
  await approval.getByRole('button', { name: '拒绝' }).click();
  await approval.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.sent.length === 2);
  assert.deepEqual(await page.evaluate(() => window.decisions), [['demo', false]]);
  assert.deepEqual(await page.evaluate(() => window.sent.map((req) => req.permissionMode)), ['ask', 'accept-edits']);
});

test('更换待发送的智能体不转移当前审批，前一条答复不能关闭后一条', async (t) => {
  const { page, changeAgent, show, choose, enter } = await open(t, null, { permission: 'ask' });
  await enter('连续等待审批');
  const approval = page.getByRole('region', { name: 'Claude 请求批准' });
  await approval.getByText('echo hello').waitFor();
  await changeAgent('Codex');
  await show(three, '请求批准');
  await choose('完全访问');
  await approval.getByRole('button', { name: '批准', exact: true }).click();
  await approval.getByText('test.md').waitFor();
  await approval.getByRole('button', { name: '拒绝' }).click();
  await approval.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.decisions), [
    ['demo', true],
    ['second', false],
  ]);
  await enter('新消息');
  await page.waitForFunction(() => window.sent.length === 2);
  assert.deepEqual(await page.evaluate(() => window.sent.map((req) => [req.agent, req.permissionMode])), [
    ['claude', 'ask'],
    ['codex', 'full-access'],
  ]);
});

test('停止时撤下审批，旧消息的迟到请求不影响 Pi', async (t) => {
  const { page, picker, changeAgent, enter } = await open(t, null, { permission: 'ask' });
  await enter('等待审批');
  const approval = page.getByRole('region', { name: 'Claude 请求批准' });
  await approval.waitFor();
  await page.getByRole('button', { name: '停止生成' }).click();
  await approval.waitFor({ state: 'hidden' });
  await changeAgent('Pi');
  await page.evaluate(() => window.emitApproval({ approval: { id: 'late', title: '旧请求', detail: 'echo late' } }));
  await enter('Pi 消息');
  await page.waitForFunction(() => window.sent.length === 2);
  const last = await page.evaluate(() => window.sent.at(-1));
  assert.equal(last.agent, 'pi');
  assert.equal(last.permissionMode, undefined);
  assert.equal(last.allowEdits, undefined);
  assert.equal(await picker.count(), 0);
  assert.equal(await page.getByText('echo late').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.decisions), []);
});

test('默认完全访问时切换智能体和 /clear 仍保持计划只读，手动退出后恢复权限', async (t) => {
  const { page, changeAgent, picker, enter } = await open(t);
  await enter('/plan');
  const exit = page.getByRole('button', { name: '退出计划模式' });
  await exit.waitFor();
  await changeAgent('Antigravity');
  await page.getByRole('button', { name: '权限 计划模式（只读）' }).waitFor();
  await enter('/clear');
  await exit.waitFor();
  await changeAgent('Pi');
  assert.equal(await picker.count(), 0);
  await enter('只做计划');
  await page.waitForFunction(() => window.sent.length === 1);
  await exit.click();
  await enter('执行计划');
  await page.waitForFunction(() => window.sent.length === 2);
  assert.deepEqual(await page.evaluate(() => window.sent.map((r) => [r.agent, r.plan, r.permissionMode])), [
    ['pi', true, undefined],
    ['pi', false, 'full-access'],
  ]);
});

test('窗口恢复保留 ACP 权限，计划模式锁定只读，非法的 Codex 编辑权限回退', async (t) => {
  const { page, picker, changeAgent, show, enter } = await open(t, {
    activeAgent: 'antigravity',
    pendingSwitch: 'codex',
    permissions: { antigravity: 'auto', codex: 'accept-edits' },
    interactionMode: 'plan',
  });
  await page.getByRole('button', { name: '权限 计划模式（只读）' }).waitFor();
  await picker.click();
  assert.equal(await page.locator('[role="menuitemradio"][aria-disabled="true"]').count(), 3);
  await page.keyboard.press('Escape');
  await enter('计划测试');
  await page.waitForFunction(() => window.sent.length === 1);
  const [request] = await page.evaluate(() => window.sent);
  assert.equal(request.plan, true);
  assert.equal(request.permissionMode, undefined);
  await page.getByRole('button', { name: '退出计划模式' }).click();
  await show(three, '请求批准');
  await page.keyboard.press('Escape');
  await changeAgent('Antigravity');
  await show(four, '替我批准');
});
