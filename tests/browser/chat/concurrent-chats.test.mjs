import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';

async function open(t) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme: 'light', agent: 'codex' });
  await page.goto(url);
  const active = (name) => page.locator('[data-sidebar-active-path="/' + name + '"]').waitFor();
  const row = (name) => page.locator('[data-sidebar-row-path="/' + name + '"]');
  const editor = page.locator('[data-active-group] [data-native-chat-prompt-editor]');
  const send = async (text) => {
    await editor.fill(text);
    await editor.press('Enter');
  };
  const switchTo = async (name) => {
    assert.equal(await row(name).getAttribute('aria-disabled'), null);
    await openWorkspace(page, name);
    await active(name);
  };
  await active('alpha');
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.turns = [];
    window.decisions = [];
    window.notifications = [];
    window.mygo.callWith = (method, args, options) => {
      if (method === 'AppService.Chat') {
        const [request, output] = args;
        window.requests.push(request);
        return new Promise((resolve, reject) => {
          const emit = output.listener;
          const finish = (delta) => {
            if (delta) emit({ delta });
            resolve({ usage: { tokens: 10, window: 32000 } });
          };
          window.turns.push({ emit, finish, reject, signal: options.signal });
        });
      }
      if (method === 'AppService.ResolveTurnApproval') window.decisions.push(args);
      if (method === 'AppService.NotifyWorkspaceTurn') window.notifications.push(args);
      if (method === 'AppService.SelectWorktree') {
        if (args[0] !== '/' + args[1]) throw new Error('工作树与项目不匹配');
        method = 'AppService.SelectWorkspace';
      }
      if (['AppService.SelectWorkspace', 'AppService.SelectWorkspaceAtRef', 'AppService.WorkspaceDetails'].includes(method)) {
        return call(method, args, options).then((workspace) => {
          const branch = (path) => (path === '/beta' ? 'dev' : 'main');
          return {
            ...workspace,
            branch: branch(workspace.path),
            recent: workspace.recent.map((row) => ({ ...row, branch: branch(row.path) })),
          };
        });
      }
      return call(method, args, options);
    };
  });
  const requests = async (count) => {
    await page.waitForFunction((n) => window.requests.length >= n, count);
    return page.evaluate(() => window.requests);
  };
  const working = (name) => row(name).locator('[aria-label="工作中"]');
  return { page, active, editor, requests, row, send, switchTo, working };
}

test('同一项目两个对话与另一项目同时运行，切回和停止只影响目标对话', async (t) => {
  const { page, active, editor, requests, row, send, switchTo, working } = await open(t);
  const branch = page.locator('[data-active-group]').getByRole('button', { name: /^切换分支：/ });
  await send('甲项目第一项');
  await requests(1);
  await working('alpha').waitFor();
  assert.equal(await branch.isDisabled(), true);
  await row('alpha').hover();
  await page.getByRole('button', { name: '在 alpha 中新建会话', exact: true }).click();
  await send('甲项目第二项');
  await requests(2);
  await switchTo('beta');
  assert.equal(await branch.isDisabled(), false);
  await send('乙项目任务');
  const [first, second, other] = await requests(3);
  assert.deepEqual([first.path, second.path, other.path], ['/alpha', '/alpha', '/beta']);
  assert.equal(new Set([first.tabId, second.tabId, other.tabId]).size, 3);
  await working('alpha').waitFor();
  await working('beta').waitFor();
  await page.evaluate(() => {
    window.turns[2].emit({ delta: '乙项目输出' });
    window.turns[0].emit({ delta: '第一项输出' });
    window.turns[1].emit({ delta: '第二项输出' });
  });
  const pane = page.locator('[data-active-group] [data-native-chat-pane]');
  await pane.getByText('乙项目输出', { exact: true }).waitFor();
  assert.doesNotMatch(await pane.innerText(), /第一项输出|第二项输出/);
  await editor.fill('乙项目未发送');
  await page.locator('[data-titlebar-left] [aria-label="后退"]').click();
  await active('alpha');
  assert.equal(await pane.getAttribute('data-native-chat-pane'), second.tabId);
  await pane.getByText('第二项输出', { exact: true }).waitFor();
  await pane.getByRole('button', { name: '停止生成', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.turns.map((turn) => turn.signal.aborted)), [false, true, false]);
  await page.evaluate(() => {
    window.turns[1].finish('不应出现的迟到回复');
    window.turns[0].finish('结束');
  });
  await working('alpha').waitFor({ state: 'hidden' });
  assert.doesNotMatch(await pane.innerText(), /迟到回复|第一项输出|乙项目输出/);
  await page.locator('[data-tab-id="' + first.tabId + '"]').click();
  await pane.getByText('第一项输出结束', { exact: true }).waitFor();
  assert.equal(await branch.isDisabled(), false);
  await switchTo('beta');
  assert.equal(await editor.innerText(), '乙项目未发送');
  await page.evaluate(() => window.turns[2].finish('结束'));
  await pane.getByText('乙项目输出结束', { exact: true }).waitFor();
  assert.equal(await editor.innerText(), '乙项目未发送');
});

test('后台自动续发沿用原目录、分支、标签页和线程，切换中的项目不接收消息', async (t) => {
  const { page, active, editor, requests, row, send, switchTo, working } = await open(t);
  await send('甲任务');
  const [first] = await requests(1);
  await send('排队继续甲任务');
  await page.locator('[data-queued-message-id]').waitFor();
  await page.getByRole('button', { name: '选择项目：alpha' }).click();
  await page.getByRole('option', { name: /beta/ }).click();
  await active('beta');
  await send('乙任务');
  await requests(2);
  await page.evaluate(() => {
    window.delaySelection = true;
  });
  await openWorkspace(page, 'gamma');
  await page.waitForFunction(() => window.selectNow);
  await page.evaluate(() => {
    window.turns[0].emit({ resume: { threadId: 'alpha-thread', filePath: '/alpha/log' } });
    window.turns[0].finish('甲完成');
  });
  const [, other, queued] = await requests(3);
  assert.equal(queued.path, '/alpha');
  assert.equal(queued.branch, first.branch);
  assert.equal(queued.tabId, first.tabId);
  assert.equal(queued.prompt, '排队继续甲任务');
  assert.equal(queued.resume.threadId, 'alpha-thread');
  assert.equal(other.path, '/beta');
  assert.equal(other.branch, 'dev');
  assert.notEqual(queued.branch, other.branch);
  assert.equal(other.resume, undefined);
  await page.evaluate(() => {
    window.delaySelection = false;
    window.selectNow();
  });
  await active('gamma');
  await editor.fill('丙项目草稿');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });
    window.turns[2].finish('排队任务完成');
    window.turns[1].finish('乙完成');
  });
  await working('alpha').waitFor({ state: 'hidden' });
  await working('beta').waitFor({ state: 'hidden' });
  await row('alpha').locator('[aria-label="未读"]').waitFor();
  await row('beta').locator('[aria-label="未读"]').waitFor();
  assert.equal(await row('gamma').locator('[aria-label="未读"]').count(), 0);
  assert.equal(await editor.innerText(), '丙项目草稿');
  assert.deepEqual(await page.evaluate(() => window.notifications), [
    ['/alpha', first.tabId, false],
    ['/beta', other.tabId, false],
  ]);
  await switchTo('alpha');
  await page.getByText('排队任务完成', { exact: true }).first().waitFor();
  assert.equal(await page.locator('[data-queued-message-id]').count(), 0);
});

test('两个项目同时等待审批，切换标签页后各自独立答复', async (t) => {
  const { page, send, requests, row, switchTo, working } = await open(t);
  await send('甲待批准');
  const [first] = await requests(1);
  await switchTo('beta');
  await send('乙待批准');
  await requests(2);
  await page.evaluate(() => {
    window.turns[0].emit({ approval: { id: 'a', title: '运行命令', detail: '甲命令' } });
    window.turns[1].emit({ approval: { id: 'b', title: '运行命令', detail: '乙命令' } });
  });
  const card = page.locator('[data-active-group]').getByRole('region', { name: /请求批准/ });
  const waiting = (name) => row(name).locator('[aria-label="等待批准"]');
  await waiting('alpha').waitFor();
  await waiting('beta').waitFor();
  await page.locator('[data-active-group] [data-tab-id] [aria-label="等待批准"]').waitFor();
  await card.getByText('乙命令').waitFor();
  await card.getByRole('button', { name: '拒绝' }).click();
  await page.evaluate(() => window.turns[1].emit({ approvalResolved: 'b' }));
  await working('beta').waitFor();
  await waiting('alpha').waitFor();
  const session = page.locator('[data-sidebar-agent-tab="' + first.tabId + '"]');
  if (!(await session.isVisible()))
    await page.locator('[data-worktree-card-id="alpha"] [data-worktree-agent-mark-stack]').click();
  await session.click();
  await card.getByText('甲命令').waitFor();
  await card.getByRole('button', { name: '批准', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.decisions), [
    ['b', false],
    ['a', true],
  ]);
  await page.evaluate(() => {
    window.turns[0].finish('执行完成');
    window.turns[1].finish('已拒绝');
  });
  await page.getByText('执行完成', { exact: true }).first().waitFor();
  await waiting('alpha').waitFor({ state: 'hidden' });
});

test('工作区看板可切换项目，活动列表能直接回到后台等待批准的对话', async (t) => {
  const { page, send, requests } = await open(t);
  await send('请在甲项目中操作');
  const [first] = await requests(1);
  await page.locator('[data-workspace-board-trigger]').click();
  await page.locator('[data-workspace-board-card-id="beta"]').click();
  await page.locator('[data-workspace-board]').waitFor({ state: 'hidden' });
  await send('处理乙项目');
  const [, other] = await requests(2);
  assert.equal(other.path, '/beta');
  await page.evaluate(() => window.turns[0].emit({ approval: { id: 'a', title: '读取文件', detail: '甲的文件' } }));
  await page.locator('[data-app-rail-item="activity"]').click();
  const entry = (id) => page.locator('[data-activity-inbox-key="agent:' + id + '"]');
  await entry(other.tabId).locator('[aria-label="工作中"]').waitFor();
  await entry(first.tabId).locator('[aria-label="等待批准"]').waitFor();
  await page.getByRole('button', { name: '按状态筛选活动' }).click();
  await page.getByRole('menuitemradio', { name: '需要处理' }).click();
  await entry(other.tabId).waitFor({ state: 'hidden' });
  await entry(first.tabId).click();
  const card = page.locator('[data-active-group]').getByRole('region', { name: /请求批准/ });
  await card.getByText('甲的文件').waitFor();
  await card.getByRole('button', { name: '批准', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.turns.map((turn) => turn.signal.aborted)), [false, false]);
  await page.evaluate(() => {
    window.turns[1].finish('乙完成');
    window.turns[0].finish('甲完成');
  });
  await page.locator('[data-active-group] [data-native-chat-pane]').getByText('甲完成', { exact: true }).waitFor();
});

test('进入项目只读取当前标签页，其他对话仍有未读标记', async (t) => {
  const { page, send, requests, row, switchTo, working } = await open(t);
  await send('甲的第一项');
  await requests(1);
  await row('alpha').hover();
  await page.getByRole('button', { name: '在 alpha 中新建会话', exact: true }).click();
  await send('甲的第二项');
  const [first, second] = await requests(2);
  await switchTo('beta');
  await page.evaluate(() => {
    window.turns[1].finish('第二项已完成');
    window.turns[0].finish('第一项已完成');
  });
  const unread = row('alpha').locator('[aria-label="未读"]');
  await working('alpha').waitFor({ state: 'hidden' });
  await unread.waitFor();
  await switchTo('alpha');
  const tab = (id) => page.locator('[data-tab-id="' + id + '"]');
  await page.getByText('第二项已完成', { exact: true }).first().waitFor();
  await tab(second.tabId).locator('[aria-label="未读回复"]').waitFor({ state: 'hidden' });
  await tab(first.tabId).locator('[aria-label="未读回复"]').waitFor();
  await unread.waitFor();
  await tab(first.tabId).click();
  await page.getByText('第一项已完成', { exact: true }).first().waitFor();
  await unread.waitFor({ state: 'hidden' });
});

test('后台发送失败只恢复原项目草稿，保留当前项目的新输入', async (t) => {
  const { page, send, requests, row, switchTo, editor } = await open(t);
  await send('甲未能发送的原稿');
  await requests(1);
  await switchTo('beta');
  await editor.fill('乙新输入的草稿');
  await page.evaluate(() => window.turns[0].reject(new Error('甲连接失败')));
  await row('alpha').locator('[aria-label="未读"]').waitFor();
  assert.equal(await editor.innerText(), '乙新输入的草稿');
  assert.equal(await page.locator('[data-active-group]').getByText('甲连接失败', { exact: true }).count(), 0);
  await switchTo('alpha');
  assert.equal(await editor.innerText(), '甲未能发送的原稿');
  await page.locator('[data-active-group]').getByText('甲连接失败', { exact: true }).first().waitFor();
  await switchTo('beta');
  assert.equal(await editor.innerText(), '乙新输入的草稿');
  assert.equal(await page.evaluate(() => window.requests.length), 1);
});

test('后台队列失败保留原有顺序和新草稿，只有手动重试才继续', async (t) => {
  const { page, send, requests, row, switchTo, editor } = await open(t);
  await send('开始');
  const [first] = await requests(1);
  await send('待重试');
  await send('后续消息');
  await editor.fill('甲的新草稿');
  await switchTo('beta');
  await page.evaluate(() => window.turns[0].finish('开始完成'));
  await requests(2);
  await page.evaluate(() => window.turns[1].reject(new Error('后台发送失败')));
  await row('alpha').locator('[data-workspace-failure]').waitFor();
  await send('乙照常工作');
  const [, , other] = await requests(3);
  assert.equal(other.path, '/beta');
  await switchTo('alpha');
  assert.equal(await editor.innerText(), '甲的新草稿');
  const failed = page.locator('[data-queued-message-state="failed"]');
  await failed.getByText('待重试', { exact: true }).waitFor();
  await page.locator('[data-queued-message-state="waiting"]').getByText('后续消息', { exact: true }).waitFor();
  await failed.getByRole('button', { name: '重试' }).click();
  const retry = (await requests(4))[3];
  assert.deepEqual([retry.path, retry.tabId, retry.prompt], ['/alpha', first.tabId, '待重试']);
  await page.evaluate(() => window.turns[3].finish('重试成功'));
  const next = (await requests(5))[4];
  assert.deepEqual([next.path, next.tabId, next.prompt], ['/alpha', first.tabId, '后续消息']);
  await page.evaluate(() => {
    window.turns[4].finish('后续完成');
    window.turns[2].finish('乙也完成');
  });
  await page.getByText('后续完成', { exact: true }).first().waitFor();
  assert.equal(await editor.innerText(), '甲的新草稿');
});
