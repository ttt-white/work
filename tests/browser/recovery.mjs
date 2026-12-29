import { newTab, paneMenu } from './support/panes.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';
import { openWorkspace } from './support/workspace.mjs';

const editorSelector = '[data-native-chat-dock-pinned] [data-native-chat-prompt-editor]';
const conversationKey = 'work:conversations:v1';
const manifest = JSON.parse(readFileSync('dist/.vite/manifest.json', 'utf8'));
function chunk(component) {
  // Vite can share a picker chunk between several import sites.
  const entry =
    manifest['src/chat/components/' + component + '.tsx'] ??
    Object.values(manifest).find((row) => row.file.startsWith('assets/' + component + '-'));
  assert.ok(entry, component);
  return entry.file;
}
const question = { id: 'question', role: 'user', timestamp: 1790000000000, markdown: '乙项目专属问题' };
const answer = { id: 'answer', role: 'assistant', timestamp: 1790000000001, markdown: '乙项目专属答案' };
function conversation(workspacePath, messages = [question, answer]) {
  return JSON.stringify({ workspacePath, activeTabId: 'restored', tabs: [{ id: 'restored', activeAgent: 'codex', messages }] });
}

async function setup(t, agent = 'codex') {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme: 'light', agent });
  return { page, url, editor: page.locator('[data-active-group]').locator(editorSelector) };
}

async function seed(page, key, raw) {
  await page.addInitScript(
    ({ key, raw }) => {
      if (sessionStorage.getItem('seeded')) return;
      localStorage.setItem(key, raw);
      sessionStorage.setItem('seeded', '1');
    },
    { key, raw },
  );
}

for (const native of [false, true]) {
  test((native ? '桌面' : '网页') + '恢复损坏会话时保留有效消息和原始缓存，刷新仍能打开', async (t) => {
    const { page, url } = native ? await setup(t) : await previewPage(t);
    const raw = conversation('/alpha', [null, question, { ...answer, markdown: undefined }, { ...answer, blocks: [null] }]);
    await seed(page, 'chat:conversations:v1', raw);
    await page.goto(url);
    for (let i = 0; i < 2; i++) {
      if (i) await page.reload();
      await page.locator(editorSelector).waitFor();
      await page.getByText(answer.markdown, { exact: true }).first().waitFor();
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), conversationKey), raw);
    }
  });
}

for (const key of [conversationKey, 'chat:conversations:v1', 'work:window-transfer:example']) {
  test(key + ' 只在原项目恢复，切换前后的请求分别使用各自的历史', async (t) => {
    const { page, url, editor } = await setup(t);
    const transfer = key.includes('window-transfer');
    await seed(page, key, conversation('/beta'));
    await page.goto(url + (transfer ? '?transfer=example&project=/beta' : ''));
    await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
    assert.equal(await page.getByText(answer.markdown, { exact: true }).count(), 0);
    if (transfer) assert.ok(await page.evaluate((key) => localStorage.getItem(key), key));
    await editor.fill('甲项目新请求');
    await editor.press('Enter');
    await page.waitForFunction(() => window.requests.length === 1);
    const first = await page.evaluate(() => window.requests[0]);
    assert.equal(first.path, '/alpha');
    assert.doesNotMatch(JSON.stringify(first), /乙项目|restored/);
    await editor.fill('甲项目未发送的草稿');
    await openWorkspace(page, 'beta');
    await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
    await page.getByText(answer.markdown, { exact: true }).first().waitFor();
    if (transfer) assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), null);
    assert.equal((await editor.innerText()).trim(), '');
    await editor.fill('继续乙项目');
    await editor.press('Enter');
    await page.waitForFunction(() => window.requests.length === 2);
    const second = await page.evaluate(() => window.requests[1]);
    assert.equal(second.path, '/beta');
    assert.equal(second.tabId, 'restored');
    assert.deepEqual(
      second.history.map((row) => row.text),
      [question.markdown, answer.markdown],
    );
    assert.doesNotMatch(JSON.stringify(second), /甲项目/);
    await openWorkspace(page, 'alpha');
    await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
    assert.equal(await editor.innerText(), '甲项目未发送的草稿');
  });
}

test('预览页指定项目后不会显示其他项目的缓存', async (t) => {
  const { page, url } = await previewPage(t);
  await seed(page, conversationKey, conversation('/beta'));
  await page.addInitScript(() =>
    localStorage.setItem('work:preview-workspace:v1', JSON.stringify({ path: '/alpha', branch: 'main' })),
  );
  await page.goto(url);
  await page.locator('[aria-label="选择项目：alpha"]').first().waitFor();
  await page.locator(editorSelector).waitFor();
  assert.equal(await page.getByText(answer.markdown, { exact: true }).count(), 0);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), conversationKey), conversation('/beta'));
});

for (const [issue, raw] of [
  ['无归属', conversation(undefined)],
  ['消息缺失', conversation('/alpha', [question, null, answer])],
  ['附件损坏', conversation('/alpha', [{ ...question, images: [null] }, answer])],
]) {
  test('跨窗口转移' + issue + '时不确认接收，也不带入新聊天', async (t) => {
    const { page, url, editor } = await setup(t);
    const key = 'work:window-transfer:broken';
    await seed(page, key, raw);
    await page.goto(url + '?transfer=broken&project=/alpha');
    await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), raw);
    assert.equal(await page.getByText(answer.markdown, { exact: true }).count(), 0);
    await editor.fill('本项目的新请求');
    await editor.press('Enter');
    await page.waitForFunction(() => window.requests.length === 1);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(window.requests)), /乙项目|restored/);
  });
}

test('无路径旧记录能恢复，旧流式回答不会阻塞新消息', async (t) => {
  const { page, url, editor } = await setup(t);
  await seed(page, conversationKey, conversation(undefined, [question, { ...answer, streaming: true }]));
  await page.goto(url);
  await page.getByText(answer.markdown, { exact: true }).first().waitFor();
  await editor.fill('新请求');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  const request = await page.evaluate(() => window.requests[0]);
  assert.equal(request.path, '/alpha');
  assert.deepEqual(
    request.history.map((row) => row.text),
    [question.markdown],
  );
});

test('终端主题读取被拒绝时跟随应用且终端仍能打开', async (t) => {
  const { page, url } = await setup(t);
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'work-terminal-theme') throw new DOMException('denied', 'SecurityError');
      return read.call(this, key);
    };
  });
  await page.goto(url);
  await newTab(page);
  await page.getByRole('button', { name: '新建终端', exact: true }).click();
  await page.locator('[data-terminal-theme="app"] .xterm').waitFor();
  const menu = await paneMenu(page);
  await menu.getByRole('menuitem', { name: '终端主题' }).hover();
  await page.getByRole('menuitemradio', { name: /跟随应用/, checked: true }).waitFor();
});

for (const [name, component, ready] of [
  ['设置', 'settings-page', '[data-settings-page]'],
  ['自动化', 'automations/page', '[data-automations-page-title]'],
  ['MCP 面板', 'mcp-tray', '[data-native-chat-mcp-tray]'],
]) {
  test(name + ' 资源中断后可关闭、重开和原地重试，草稿与附件保留且不误发送', async (t) => {
    const { page, url, editor } = await setup(t, 'pi');
    const file = chunk(component);
    let blocked = true,
      requests = 0;
    await page.route(url + file, (route) => {
      requests++;
      return blocked ? route.abort() : route.continue();
    });
    await page.goto(url);
    const dock = page.locator('[data-native-chat-dock-pinned]');
    await dock
      .locator('input[type=file]')
      .setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('keep') });
    const attachment = dock.getByText('note.txt', { exact: true });
    await attachment.waitFor();
    await editor.fill('保留草稿');
    const open = async () => {
      if (component === 'settings-page') {
        await page.locator('[data-app-rail-item=account]').click();
      } else if (component === 'mcp-tray') {
        await editor.fill('/mcp 保留草稿');
        await editor.press('Enter');
      } else await page.locator('[data-app-rail-item=automations]').click();
    };
    const error = page.getByRole('alert').filter({ hasText: name + '加载失败' });
    await open();
    await error.waitFor();
    assert.ok(await page.locator('[data-app-rail-item=workspaces]').isVisible());
    await error.getByRole('button', { name: '关闭' }).click();
    await error.waitFor({ state: 'detached' });
    await attachment.waitFor();
    assert.equal(await editor.innerText(), '保留草稿');
    await open();
    await error.waitFor();
    blocked = false;
    await error.getByRole('button', { name: '重试' }).click();
    await page.locator(ready).waitFor();
    assert.equal(requests, 3, '只在打开、重开和手动重试时请求资源');
    if (component !== 'mcp-tray') await page.locator('[data-app-rail-item=workspaces]').click();
    await attachment.waitFor();
    assert.equal(await editor.innerText(), '保留草稿');
    assert.deepEqual(await page.evaluate(() => window.requests), []);
  });
}

for (const [component, trigger, loaded] of [
  ['new-tab-menu', null, '[aria-label="新建终端"]'],
  ['terminal-pane', null, '.xterm'],
  ['model-picker', '[data-native-chat-model-picker]:visible', '[data-agent-launch-picker]'],
  ['recent-project-menu', '[aria-label="选择项目：alpha"]', '[aria-label="搜索最近项目"]'],
  ['right-sidebar-explorer', '[data-left-view="files"]', '[data-orca-explorer-shell]'],
  ['right-sidebar-search', '[data-activity-item-id="search"]', '[data-search-panel]'],
  ['right-sidebar-source-control', '[data-activity-item-id="changes"]', '[data-source-control-panel]'],
  ['source-control-branch', '[aria-label="切换分支：main"]', '[aria-label="搜索分支"]'],
  ['workspace-board', '[data-workspace-board-trigger]', '[data-workspace-board]'],
  ['workspace-board-dialog', '[aria-label="新建工作区"]', '[data-worktree-popover]'],
  ['workspace-jump', '[aria-label="搜索工作树和标签页"]', '[data-workspace-jump]'],
  ['sidebar-options-content', '[aria-label="工作区选项"]', '[data-workspace-options]'],
  ['activity-inbox', '[data-app-rail-item="activity"]', '[data-activity-inbox]'],
  ['orchestration/dialog', '[data-orchestration-trigger]', '[data-orchestration-dialog]'],
  ['project-admission-dialog', '[aria-label="添加项目"]', '[data-project-admission="create"]'],
  ['ports-panel', '[data-ports-trigger]', '[data-external-ports]'],
  ['resource-panel', '[data-resource-manager-trigger]', '[data-resource-tree]'],
  ['resource-overview', '[data-resource-manager-trigger]', '[data-resource-tree]'],
  ['resource-cleanup', '[data-resource-manager-trigger]', '[data-resource-cleanup]'],
  ['resource-terminals', '[data-resource-manager-trigger]', '[data-resource-pty]'],
]) {
  test(component + ' 模块不可用时局部重试，工作台保持可用', async (t) => {
    const { page, url, editor } = await setup(t);
    const asset = url + chunk(component);
    await page.route(asset, (route) => route.abort());
    await page.goto(url);
    await editor.fill('保留未发送的输入');
    if (trigger) await page.locator(trigger).first().click();
    else await newTab(page);
    if (component === 'terminal-pane') await page.getByRole('button', { name: '新建终端', exact: true }).click();
    if (component === 'project-admission-dialog') await page.getByRole('menuitem', { name: /创建新项目/ }).click();
    if (component === 'resource-cleanup') await page.getByRole('tab', { name: /清理/ }).click();
    if (component === 'resource-terminals') await page.getByRole('tab', { name: /PTY/ }).click();
    const error = page.getByRole('alert').filter({ hasText: '加载失败' });
    await error.waitFor();
    if (component === 'project-admission-dialog' || component === 'workspace-board-dialog') {
      assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
      assert.equal(await page.locator('[data-action-popover]').count(), 1);
    }
    if (component === 'workspace-board') {
      assert.equal(await page.locator('[data-action-popover], [data-slot=dialog-overlay]').count(), 0);
      await page.locator('[data-workspace-board-error]').waitFor();
    }
    assert.ok(await page.locator('[data-app-rail-item=workspaces]').isVisible());
    if (component === 'workspace-jump' || component.startsWith('workspace-board') || component === 'orchestration/dialog') {
      await page.keyboard.press('Escape');
      await error.waitFor({ state: 'detached' });
      assert.equal(await editor.innerText(), '保留未发送的输入');
      await page.locator(trigger).first().click();
      await error.waitFor();
    }
    await page.unroute(asset);
    await error.getByRole('button', { name: '重试' }).click();
    await page.locator(loaded).first().waitFor();
    if (component === 'terminal-pane') await page.locator('[data-tab-id]').first().click();
    assert.deepEqual(await page.evaluate(() => window.requests), []);
    assert.equal(await editor.innerText(), '保留未发送的输入');
  });
}

for (const [component, ready] of [
  ['automations/editor', '[aria-label="自动化名称"]'],
  ['quick-command-dialog', '[aria-label="命令"]'],
  ['markdown-template-picker', '[aria-label="搜索模板"]'],
]) {
  test(component + ' 浮层加载失败后可重试，保留当前页面和未发送的输入', async (t) => {
    const { page, url, editor } = await setup(t);
    const asset = url + chunk(component);
    await page.route(asset, (route) => route.abort());
    await page.goto(url);
    await editor.fill('保留未发送的输入');
    if (component === 'automations/editor') {
      await page.locator('[data-app-rail-item=automations]').click();
      await page.getByRole('button', { name: '新建自动化', exact: true }).click();
    } else if (component === 'quick-command-dialog') {
      await page.locator('[data-app-rail-item=account]').click();
      await page.locator('[data-settings-nav=workspace]').click();
      await page.getByRole('button', { name: /添加快捷命令/ }).click();
    } else {
      await page.evaluate(() => {
        const call = window.mygo.callWith;
        window.mygo.callWith = (method, ...args) =>
          method === 'AppService.MarkdownTemplates' ? Promise.resolve(['templates/notes.md']) : call(method, ...args);
        window.dispatchEvent(
          new CustomEvent('work:markdown-command', {
            detail: { action: 'new', groupId: document.querySelector('[data-tab-group-id]').dataset.tabGroupId },
          }),
        );
      });
    }
    const failure = page.getByRole('dialog').getByRole('alert').filter({ hasText: '加载失败' });
    await failure.waitFor();
    if (component === 'markdown-template-picker') {
      assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
      assert.equal(await page.locator('[data-action-popover]').count(), 1);
    }
    await page.unroute(asset);
    await failure.getByRole('button', { name: '重试' }).click();
    await page.locator(ready).first().waitFor();
    await page.keyboard.press('Escape');
    await page.locator(ready).first().waitFor({ state: 'detached' });
    if (component !== 'markdown-template-picker') await page.locator('[data-app-rail-item=workspaces]').click();
    assert.equal(await editor.innerText(), '保留未发送的输入');
    assert.deepEqual(await page.evaluate(() => window.requests), []);
  });
}

test('权限菜单关闭期间新打开的模型选择器保留焦点，单独按 Esc 仍可回到触发器', async (t) => {
  const { page, url } = await setup(t);
  await page.goto(url);
  const permission = page.getByRole('button', { name: /^权限 / });
  const menu = page.getByRole('menuitemradio').first();
  const model = page.locator('[data-native-chat-model-picker]:visible');
  await permission.click();
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction((el) => document.activeElement === el, await permission.elementHandle());
  await permission.click();
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await model.click();
  const search = page.locator('[data-agent-launch-picker] [cmdk-input]');
  await search.waitFor();
  await menu.waitFor({ state: 'detached' });
  await search.fill('codex');
  assert.equal(await search.inputValue(), 'codex');
});
