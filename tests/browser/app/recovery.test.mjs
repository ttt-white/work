import { newTab, paneMenu } from '../support/panes.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';

const editorSelector = '[data-native-chat-dock-pinned] [data-native-chat-prompt-editor]';
const conversationKey = 'work:conversations:v1';
const manifest = JSON.parse(readFileSync('dist/.vite/manifest.json', 'utf8'));
function chunk(component) {
  // Shared chunks lose their source path. Only the workbench imports the desktop model picker directly.
  const [group, name] = component.includes('/') ? component.split('/') : [undefined, component];
  const entry =
    manifest['src/chat/' + component + '.tsx'] ??
    Object.entries(manifest).find(
      ([id]) => id.startsWith('src/chat/features/' + (group ? group + '/' : '')) && id.endsWith('/components/' + name + '.tsx'),
    )?.[1] ??
    manifest['index.html'].dynamicImports?.map((id) => manifest[id]).find((row) => row.name === component);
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

test('文件编辑器模块加载失败可原地重试，返回聊天仍保留草稿', async (t) => {
  const { page, url, editor } = await setup(t);
  const asset = url + chunk('file-pane');
  await page.route(asset, (route) => route.abort());
  await page.goto(url);
  await editor.fill('编辑器加载前的草稿');
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, ...args) => {
      if (method === 'AppService.ListWorkspaceDirectory')
        return [{ path: 'main.ts', identity: 'main.ts', version: '1', directory: false, symlink: false, ignored: false }];
      if (method === 'AppService.ReadEditorDocument') return { kind: 'text', version: '1', content: 'const value = 42;' };
      return call(method, ...args);
    };
  });
  await page.locator('[data-left-view=files]').click();
  await page.locator('[data-tree-file="main.ts"]').click();
  const failure = page.getByRole('alert').filter({ hasText: '文件加载失败' });
  await failure.waitFor();
  await page.unroute(asset);
  await failure.getByRole('button', { name: '重试' }).click();
  await page.locator('[data-file-pane="main.ts"] .monaco-editor .view-line').first().waitFor();
  await page.getByRole('button', { name: '关闭 main.ts', exact: true }).click();
  assert.equal(await editor.innerText(), '编辑器加载前的草稿');
});

async function delayedFileSearch(t, fail = false) {
  const { page, url, editor } = await setup(t);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const resource = url + chunk('right-sidebar-search');
  let requests = 0;
  await page.route(resource, async (route) => {
    requests++;
    await gate.promise;
    if (fail && requests === 1) await route.abort();
    else await route.continue();
  });
  await page.goto(url);
  await editor.fill('保留草稿');
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.scans = [];
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'AppService.ListWorkspaceDirectory')
        return [{ path: 'src', identity: 'src', version: '1', directory: true, symlink: false, ignored: false }];
      if (method === 'AppService.ListExplorerFiles') return { paths: ['main.ts', 'main.go'], ignored: [], truncated: false };
      if (method === 'AppService.SearchWorkspaceText') {
        const [, term, options] = args;
        window.scans.push([term, options.includePattern]);
        return {
          matches: [
            {
              kind: 'content',
              path: 'src/view.ts',
              line: 3,
              column: 1,
              preview: term,
              previewStart: 0,
              previewLength: term.length,
            },
          ],
          truncated: false,
        };
      }
      return call(method, args, ...rest);
    };
  });
  await page.locator('[data-left-view=files]').click();
  const tree = page.getByRole('tree', { name: '工作区文件' });
  await tree.locator('[data-tree-dir=src]').waitFor();
  await tree.evaluate((node) => {
    window.initialTree = node;
  });
  const query = page.getByRole('combobox', { name: '搜索文件名称' });
  const loading = page.getByRole('status').filter({ hasText: '正在加载搜索结果' });
  const toggle = page.locator('[data-explorer-search-toggle]');
  return { page, editor, tree, query, loading, toggle, release: gate.resolve, requests: () => requests, resource };
}

test('文件树搜索结果慢加载不丢首字、输入法、筛选和全文快捷键，迟到结果不抢焦点', async (t) => {
  const { page, editor, tree, query, loading, toggle, release, requests } = await delayedFileSearch(t);
  await tree.press('m');
  await query.waitFor();
  await page.keyboard.type('ain');
  await loading.waitFor();
  assert.equal(await query.inputValue(), 'main');
  await query.evaluate((node) => {
    for (const key of ['Escape', 'Enter'])
      node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, isComposing: true }));
  });
  assert.equal(await query.inputValue(), 'main');
  await query.press('Escape');
  await loading.waitFor({ state: 'detached' });
  await query.press('Escape');
  assert.equal(await toggle.evaluate((node) => node === document.activeElement), true);
  assert.equal(await tree.evaluate((node) => window.initialTree === node), true);
  await tree.locator('[data-tree-dir=src]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /在文件夹中查找/ }).click();
  assert.equal(await page.getByLabel('包含文件', { exact: true }).inputValue(), 'src/**');
  await query.fill('main');
  await loading.waitFor();
  await query.evaluate((node) => {
    window.initialInput = node;
  });
  await query.press('ControlOrMeta+Enter');
  await page.waitForFunction(() => window.scans.length > 0);
  assert.deepEqual(await page.evaluate(() => window.scans), [['main', 'src/**']]);
  await editor.fill('继续编辑');
  release();
  await page.getByRole('option', { name: /src\/view\.ts/ }).waitFor();
  await page.locator('[data-search-result-path="main.ts"]').waitFor();
  assert.equal(await query.evaluate((node) => node === window.initialInput), true);
  assert.equal(await editor.evaluate((node) => node === document.activeElement), true);
  await query.press('ArrowDown');
  assert.equal(
    await query.getAttribute('aria-activedescendant'),
    await page.getByRole('option', { name: /第 3 行/ }).getAttribute('id'),
  );
  assert.equal(requests(), 1);
  assert.deepEqual(await page.evaluate(() => window.requests), []);
});

test('文件树搜索结果返回前关闭面板，快捷键带入的选中文字不丢失也不再打开', async (t) => {
  const { page, editor, tree, query, loading, release, resource } = await delayedFileSearch(t);
  await editor.fill('main');
  await editor.evaluate((node) => window.getSelection().selectAllChildren(node));
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await loading.waitFor();
  assert.equal(await query.inputValue(), 'main');
  assert.deepEqual(await query.evaluate((node) => [node.selectionStart, node.selectionEnd]), [0, 4]);
  await query.press('Escape');
  await query.press('Escape');
  await editor.fill('继续编辑');
  const loaded = page.waitForResponse(resource);
  release();
  await (await loaded).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await query.count(), 0);
  assert.equal(await tree.evaluate((node) => window.initialTree === node), true);
  assert.equal(await editor.evaluate((node) => node === document.activeElement), true);
  assert.equal(await editor.innerText(), '继续编辑');
  assert.deepEqual(await page.evaluate(() => window.requests), []);
});

test('文件树搜索结果中断可原地重试，保留文字与输入焦点，清空后恢复文件树', async (t) => {
  const { page, editor, tree, query, loading, release, requests } = await delayedFileSearch(t, true);
  await tree.press('m');
  await loading.waitFor();
  release();
  const failure = page.getByRole('alert').filter({ hasText: '搜索结果加载失败' });
  await failure.waitFor();
  await page.keyboard.type('ain');
  assert.equal(await query.inputValue(), 'main');
  await failure.getByRole('button', { name: '重试' }).press('Enter');
  await page.locator('[data-search-result-path="main.ts"]').waitFor();
  assert.equal(await query.evaluate((node) => node === document.activeElement), true);
  assert.equal(await query.inputValue(), 'main');
  assert.equal(requests(), 2);
  await query.press('Escape');
  assert.equal(await query.getAttribute('aria-activedescendant'), null);
  assert.equal(await query.getAttribute('aria-busy'), 'false');
  assert.equal(await tree.evaluate((node) => window.initialTree === node), true);
  assert.equal(await editor.innerText(), '保留草稿');
  assert.deepEqual(await page.evaluate(() => window.requests), []);
});

test('插件中心慢加载保留工作区，继续输入或取消后资源到达不抢焦点', async (t) => {
  const { page, url, editor } = await setup(t);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const resource = url + chunk('plugins/center');
  let requests = 0;
  await page.route(resource, async (route) => {
    requests++;
    await gate.promise;
    await route.continue();
  });
  await page.goto(url);
  await editor.fill('保留草稿');
  const launch = page.locator('[data-app-rail-item=plugins]');
  const pending = page.getByRole('status', { name: '正在打开插件中心' });
  await launch.click();
  await pending.waitFor();
  assert.equal(await editor.isVisible(), true);
  assert.notEqual(await launch.getAttribute('aria-current'), 'page');
  await page.keyboard.press('Escape');
  await pending.waitFor({ state: 'detached' });
  await launch.click();
  await pending.waitFor();
  await editor.click();
  await pending.waitFor({ state: 'detached' });
  await editor.fill('继续编辑');
  const loaded = page.waitForResponse(resource);
  gate.resolve();
  await (await loaded).finished();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.locator('[data-plugins-page]').count(), 0);
  assert.equal(await editor.evaluate((node) => node === document.activeElement), true);
  await launch.click();
  await page.getByRole('textbox', { name: '搜索插件' }).waitFor();
  assert.equal(requests, 1);
  await page.locator('[data-app-rail-item=workspaces]').click();
  assert.equal(await editor.innerText(), '继续编辑');
});

for (const [name, component, ready] of [
  ['设置', 'settings-page', '[data-settings-page]'],
  ['插件中心', 'plugins/center', '[data-plugins-page]'],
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
      } else if (component === 'plugins/center') {
        await page.locator('[data-app-rail-item=plugins]').click();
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
