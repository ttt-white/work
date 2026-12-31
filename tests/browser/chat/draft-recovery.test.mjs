import { paneMenu } from '../support/panes.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';
import { desktop } from '../support/desktop.mjs';
async function open(t, notebook = false) {
  const { page, url } = await previewPage(t);
  const fixture = (notebook) => {
    const path = notebook ? 'notes.ipynb' : 'notes.md';
    if (notebook) localStorage.setItem('work.editor.preferences.v1', JSON.stringify({ autoSave: true, delay: 1800 }));
    const content = notebook
      ? JSON.stringify({
          nbformat: 4,
          nbformat_minor: 5,
          metadata: { kernelspec: { language: 'python' } },
          cells: [{ cell_type: 'code', metadata: {}, source: ['print(1)'], outputs: [], execution_count: null }],
        })
      : 'base';
    const call = window.mygo.callWith.bind(window.mygo);
    const listeners = new Map();
    window.mygo.on = (name, fn) => {
      let l = listeners.get(name) ?? new Set();
      listeners.set(name, l);
      l.add(fn);
      return () => l.delete(fn);
    };
    window.emitEvent = (name, data) => listeners.get(name)?.forEach((fn) => fn(data));
    window.saved = [];
    window.currentBranch = 'main';
    window.timeline = [];
    window.mygo.callWith = async (method, args, opts) => {
      const route = method.replace('AppService.', '');
      switch (route) {
        case 'SwitchBranch':
          window.currentBranch = args[2];
          window.timeline.push(route);
          method = 'AppService.Workspace';
        case 'SelectWorkspace':
        case 'SelectWorkspaceAtRef':
        case 'Workspace':
        case 'WorkspaceDetails': {
          const w = await call(method, args, opts);
          return {
            ...w,
            files: [path],
            branch: window.currentBranch,
            branches: ['main', 'feature'].map((name) => ({ name, remote: false })),
            recent: w.recent.map((p) => ({ ...p, branch: window.currentBranch })),
          };
        }
        case 'ListWorkspaceDirectory':
          return [{ path, directory: false, identity: path, ignored: false, symlink: false, version: '1' }];
        case 'ReadEditorPreview':
        case 'ReadRecoverySource':
        case 'ReadEditorDocument':
          return { kind: 'text', content: window.disk ?? content, linked: false, version: '1', identity: 'workspace' };
        case 'SetWindowCloseState':
          window.closeState = args;
          return;
        case 'ResolveEditorClose':
          window.resolved = args;
          return;
        case 'NotebookEnvironments':
          return ['/test/python'];
        case 'StartNotebookKernel':
          window.timeline.push(route);
          return 'test-kernel';
        case 'RunNotebookCell':
          window.timeline.push(route);
          await new Promise((r) => (window.returnCell = r));
          return JSON.stringify({
            status: 'ok',
            count: 1,
            outputs: [{ output_type: 'stream', name: 'stdout', text: ['unique-test-result\n'] }],
          });
        case 'StopNotebookKernel':
          window.timeline.push(route);
          return;
        case 'SaveEditorText':
          window.timeline.push(route);
          window.saved.push([window.currentBranch, ...args]);
          if (notebook) await new Promise((r) => (window.completeSave = r));
          window.disk = args[3];
          return '2';
        default:
          return call(method, args, opts);
      }
    };
  };
  await page.addInitScript({
    content:
      '(' +
      desktop.toString() +
      ')({theme:"light",agent:"codex"});(' +
      fixture.toString() +
      ')(' +
      JSON.stringify(notebook) +
      ');',
  });
  await page.goto(url);
  const toggle = page.locator('[data-left-view="files"]');
  await toggle.waitFor();
  const tree = page.getByRole('tree', { name: '工作区文件' });
  if (!(await tree.isVisible())) await toggle.click();
  await tree.locator('[data-tree-file^="notes."]').click();
  return page;
}
test('未保存的文件阻止切换分支，关闭时使用原分支', async (t) => {
  const page = await open(t);
  const editor = page.getByRole('textbox', { name: '富文本编辑器' });
  await editor.waitFor();
  await editor.getByText('base').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' draft from main');
  await page.waitForFunction(() => window.closeState?.[0]);
  const menu = await paneMenu(page);
  await menu.getByRole('menuitem', { name: '切换会话和文件' }).hover();
  await page.locator('[data-slot="dropdown-menu-sub-content"] [role=menuitem]:not([data-disabled])').first().click();
  const branch = page.getByRole('button', { name: /^切换分支：/ }).first();
  await branch.click();
  await page.getByRole('option', { name: 'feature' }).click();
  await page
    .getByText(/请先保存或放弃当前文件/)
    .first()
    .waitFor();
  assert.equal(await page.evaluate(() => window.currentBranch), 'main');
  await page.evaluate(() => window.emitEvent('editor-close-requested', { id: 37, quitting: true }));
  const save = page.getByRole('button', { name: '保存并关闭' });
  await save.waitFor();

  await save.click();
  await page.waitForFunction(() => window.resolved?.[1]);
  const saved = await page.evaluate(() => window.saved);

  assert.equal(saved[0][0], 'main');
  assert.equal(saved[0][1].workspace.branch, 'main');
  assert.match(saved[0][4], /draft from main/);
});
test('Notebook 自动保存期间收到运行结果保留输出并再次保存', async (t) => {
  const page = await open(t, true);
  await page.getByText('print(1)', { exact: true }).first().dblclick();
  await page.getByLabel('编辑单元格源码').fill('print(2)');
  await page.getByRole('button', { name: '运行全部单元格', exact: true }).click();
  await page.getByRole('button', { name: '信任并运行', exact: true }).click();
  await page.waitForFunction(() => window.returnCell && window.completeSave);
  await page.evaluate(() => window.returnCell());
  await page
    .getByText(/unique-test-result/)
    .first()
    .waitFor();
  await page.evaluate(() => window.completeSave());
  await page.waitForFunction(() => window.saved.length === 2);
  const res = await page.evaluate(() => ({ events: window.timeline, cells: JSON.parse(window.saved[1][4]).cells }));
  assert.equal(res.events.includes('StopNotebookKernel'), false);
  assert.match(JSON.stringify(res.cells[0].outputs), /unique-test-result/);
  await page.evaluate(() => window.completeSave());
  await page.waitForFunction(() => !window.closeState?.[0]);
});
test('草稿与恢复保留磁盘冲突，恢复到编辑器后允许另行保存', async (t) => {
  const page = await open(t);
  const editor = page.getByRole('textbox', { name: '富文本编辑器' });
  await editor.getByText('base').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' saved-snapshot');
  await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('work:recovery:v1:')));
  await page.reload();
  await page.locator('[data-app-rail-item="activity"]').click();
  await page.getByRole('button', { name: '草稿与恢复' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('搜索草稿').fill('snapshot');
  await dialog.getByText(/编辑文件 · notes.md/).click();
  await page.evaluate(() => (window.disk = 'changed'));
  await dialog.getByText('恢复草稿', { exact: true }).click();
  await dialog.getByText(/磁盘版本已变更/).waitFor();
  assert.equal(await page.evaluate(() => window.saved.length), 0);
  await page.evaluate(() => (window.disk = 'base'));
  await dialog.getByText('恢复草稿', { exact: true }).click();
  await page
    .getByText(/saved-snapshot/)
    .first()
    .waitFor();
});
