// Run after pnpm build:web with Playwright WebKit. No files or user preferences are changed on disk.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

function desktop({ nested }) {
  localStorage.setItem('work-shell-preferences', JSON.stringify({ rightSidebarTab: 'files' }));
  const project = { path: '/example/project', branch: 'main', name: 'project' };
  const files = Array.from({ length: 800 }, (_, i) => (nested ? 'src/' : '') + 'file-' + String(i).padStart(3, '0') + '.ts');
  const workspace = { ...project, recent: [project], files, branches: [], changes: [], detached: false };
  window.filters = [];
  window.openedItems = [];
  window.applications = [
    { id: 'vscode', label: 'VS Code', command: 'code' },
    { id: 'custom-id', label: 'RS Code', command: 'rscode' },
  ];
  const appListeners = new Set();
  window.mygo = {
    on(name, listener) {
      if (name === 'open-in-applications-changed') appListeners.add(listener);
      return () => appListeners.delete(listener);
    },
    channel: () => () => {},
    async callWith(method, args) {
      switch (method.replace('AppService.', '')) {
        case 'SelectWorkspace':
        case 'Workspace':
        case 'WorkspaceDetails':
          return workspace;
        case 'OpenInApplications':
          return window.applications;
        case 'SetOpenInApplications':
          window.applications = args[0];
          for (const listener of appListeners) listener(true);
          return window.applications;
        case 'OpenWorkspaceFileIn':
        case 'OpenWorkspaceIn':
          window.openedItems.push([method, ...args]);
          return;
        case 'Catalog':
          return { models: [], unavailable: [] };
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'SourceControlComparison':
          return { head: 'a', base: 'main', defaultBase: 'main', mergeBase: 'a', ahead: 0, behind: 0, branchHistory: false, entries: [], tracked: [] };
        case 'GitRemoteStatus':
          return { version: '1', branch: 'main', head: 'a', upstream: '', upstreamOid: '', ahead: 0, behind: 0, equivalent: false, pullFirst: false, autoStash: false };
        case 'ListWorktrees':
          return { repositoryPath: project.path, rootPath: project.path, worktrees: [], branches: [] };
        case 'ListWorkspaceDirectory':
          if (nested) await new Promise((resolve) => setTimeout(resolve, 80));
          if (nested && !args[1]) return [{ path: 'src', directory: true, identity: 'src', ignored: false, symlink: false, version: '1' }];
          return files.map((path) => ({ path, directory: false, identity: path, ignored: false, symlink: false, version: '1' }));
        case 'ListExplorerFiles':
          return { paths: files, ignored: [], truncated: true };
        case 'FilterExplorerFiles': {
          const term = args.at(-1);
          window.filters.push(term);
          if (term === 'file-001') throw new Error('Temporary error');
          if (term === 'slow') await new Promise((resolve) => { window.releaseScan = resolve; });
          return { paths: ['other/' + term + '.ts'], ignored: [], truncated: false };
        }
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        default:
          return [];
      }
    },
  };
}

async function openExplorer(t, nested = false) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { nested });
  await page.goto(url);
  const toggle = page.locator('[data-left-view="files"]');
  await toggle.waitFor();
  const tree = page.getByRole('tree', { name: '工作区文件' });
  if (!(await tree.isVisible())) await toggle.click();
  if (nested) await tree.locator('[data-tree-dir="src"]').click();
  await tree.locator('[data-tree-file$="file-000.ts"]').waitFor();
  return { page, toggle, tree };
}

test('suppress the WebView menu while keeping editing and app context menus', async (t) => {
  const { page, tree } = await openExplorer(t);
  const toggle = page.locator('[data-activity-item-id=changes]');
  const canceled = (target) =>
    target.evaluate((el) => !el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
  const divider = page.getByRole('separator', { name: '调整右侧边栏宽度' });
  assert.equal(await canceled(divider), true);
  assert.equal(await canceled(page.locator('body')), true);
  assert.equal(await page.getByRole('menu').count(), 0);

  await tree.locator('[data-tree-file="file-000.ts"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /复制相对路径/ }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });

  const menu = page.getByRole('menu', { name: '右侧面板选项' });
  await toggle.click({ button: 'right' });
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await toggle.press('Shift+F10');
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });

  await page.locator('[data-explorer-search-toggle]').click();
  const input = page.locator('[data-explorer-query-input="files"]');
  assert.equal(await canceled(input), false);
});

test('a failed scan of a capped listing falls back only for that query, and late scans are ignored', async (t) => {
  const { page } = await openExplorer(t);
  await page.locator('[data-explorer-search-toggle]').click();
  const query = page.locator('[data-explorer-query-input="files"]');
  const error = page.getByText('无法筛选完整文件列表，请刷新后重试。');
  const option = (path) => page.locator('[role=option][data-search-result-path="' + path + '"]');
  await query.fill('file-001');
  await error.waitFor();
  await option('file-001.ts').waitFor();
  await query.fill('slow');
  await page.waitForFunction(() => window.releaseScan);
  await error.waitFor({ state: 'hidden' });
  await query.fill('目标');
  await option('other/目标.ts').waitFor();
  await page.evaluate(() => {
    window.releaseScan();
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  assert.deepEqual(await page.evaluate(() => window.filters), ['file-001', 'slow', '目标']);
  assert.equal(await option('other/slow.ts').count(), 0);
  assert.ok(await option('other/目标.ts').isVisible());
  assert.equal(await error.count(), 0);
});

test('dragging near either edge scrolls a virtual tree, stops on dragend and restores the viewport after switching panels', async (t) => {
  const { page, toggle, tree } = await openExplorer(t);
  await tree.evaluate((el) => {
    const dataTransfer = new DataTransfer();
    const source = el.querySelector('[data-tree-file="file-000.ts"]');
    const rect = el.getBoundingClientRect();
    window.dragTree = (type, y) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const clientX = rect.left + 30;
      Object.defineProperties(event, { dataTransfer: { value: dataTransfer }, clientX: { value: clientX }, clientY: { value: y } });
      const target = type === 'dragstart' ? source : document.elementFromPoint(clientX, y);
      target.dispatchEvent(event);
    };
    window.dragTree('dragstart', rect.top + 20);
    window.dragTree('dragover', rect.bottom - 3);
  });
  await page.waitForFunction(() => document.querySelector('[role=tree]').scrollTop > 350);
  const start = await tree.evaluate((el) => {
    window.dragTree('dragover', el.getBoundingClientRect().top + 3);
    return el.scrollTop;
  });
  await page.waitForFunction((start) => document.querySelector('[role=tree]').scrollTop < start - 100, start);
  const stopped = await tree.evaluate((el) => {
    window.dragTree('dragend', el.getBoundingClientRect().top + 3);
    return el.scrollTop;
  });
  const offset = await tree.evaluate(async (el) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return el.scrollTop;
  });
  assert.equal(offset, stopped);
  await tree.evaluate((el) => el.scrollTo({ top: 13000, behavior: 'instant' }));
  const target = tree.locator('[data-tree-file="file-500.ts"]');
  await target.waitFor();
  await page.locator('[data-left-view="workspaces"]').click();
  await tree.waitFor({ state: 'detached' });
  await toggle.click();
  await target.waitFor();
  assert.equal(await tree.evaluate((el) => el.scrollTop), 13000);
  assert.ok((await tree.getByRole('treeitem').count()) < 70);
});


test('scroll restoration waits for an expanded directory whose children arrive after the root', async (t) => {
  const { page, tree, toggle } = await openExplorer(t, true);
  const target = tree.locator('[data-tree-file="src/file-500.ts"]');
  await tree.evaluate((el) => el.scrollTo({ top: 13026, behavior: 'instant' }));
  await target.waitFor();
  await page.locator('[data-left-view="workspaces"]').click();
  await tree.waitFor({ state: 'detached' });
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('[role=tree]')?.scrollHeight >= 800 * 26);
  assert.equal(await tree.evaluate((el) => el.scrollTop), 13026);
  await target.waitFor();
});

test('Open In keeps a custom RS Code ID, syncs icons, and sends the selected file or workspace', async (t) => {
  const { page, tree } = await openExplorer(t);
  const item = (name) => page.getByRole('menuitem', { name, exact: true });
  const section = page.locator('#general-open-in-apps');
  const openFileMenu = async () => {
    await tree.locator('[data-tree-file="file-000.ts"]').click({ button: 'right' });
    await item('打开于').hover();
    await item('RS Code').waitFor();
  };
  const edit = async () => {
    await item('自定义应用程序…').click();
    await section.getByRole('button', { name: '编辑应用程序' }).nth(1).click();
  };
  await openFileMenu();
  const original = await item('RS Code').locator('img').getAttribute('src');
  assert.ok(original);
  await edit();
  assert.equal(await section.getByRole('radio', { name: '自动' }).isChecked(), true);
  assert.equal(await section.getByRole('radio', { name: 'RS Code' }).locator('img').getAttribute('src'), original);
  await section.getByRole('radio', { name: '终端' }).click();
  await page.waitForFunction(() => window.applications[1].icon === 'terminal');
  const upload = section.getByLabel('上传应用图标');
  await upload.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a PNG') });
  await section.getByRole('alert').waitFor();
  assert.equal(await page.evaluate(() => window.applications[1].icon), 'terminal');
  await upload.setInputFiles('src/chat/icons/zed.png');
  await section.getByRole('radio', { name: '已上传的图标' }).waitFor();
  const custom = await page.evaluate(() => window.applications[1].icon);
  assert.ok(custom.startsWith('data:image/png;base64,'));
  await page.getByRole('button', { name: '关闭设置' }).click();
  await openFileMenu();
  assert.equal(await item('RS Code').locator('img').getAttribute('src'), custom);
  await item('RS Code').click();
  await page.getByRole('button', { name: '更多文件管理器操作' }).click();
  assert.equal(await item('在 RS Code 中打开').locator('img').getAttribute('src'), custom);
  await item('在 RS Code 中打开').click();
  assert.deepEqual(await page.evaluate(() => window.openedItems), [
    ['AppService.OpenWorkspaceFileIn', '/example/project', 'file-000.ts', 'custom-id'],
    ['AppService.OpenWorkspaceIn', '/example/project', '', 'custom-id'],
  ]);
  await openFileMenu();
  await edit();
  await section.getByRole('radio', { name: '自动' }).click();
  await page.waitForFunction(() => !window.applications[1].icon);
  await page.getByRole('button', { name: '关闭设置' }).click();
  await openFileMenu();
  assert.equal(await item('RS Code').locator('img').getAttribute('src'), original);
});
