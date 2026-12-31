import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

test('文件更改视图后台刷新基线时保留编辑器、焦点和撤销记录', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' +
      desktop +
      ")({theme:'light',agent:'codex'});" +
      String.raw`
    const base = window.mygo.callWith;
    window.baseVersion = '1';
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'AppService.ReadEditorBase') {
        window.baseReads = (window.baseReads ?? 0) + 1;
        if (window.blockBase) await new Promise(resolve => window.releaseBase = resolve);
        return 'const value = 1;\n';
      }
      if (method === 'AppService.ReadEditorDocument')
        return {kind:'text',content:'const value = 2;\n',version:'file-1',identity:'file-1',size:17};
      if (method === 'AppService.ListWorkspaceDirectory')
        return [{path:'main.ts',directory:false,identity:'main',version:'file-1',ignored:false,symlink:false}];
      const result = await base(method,args,options);
      if (method === 'AppService.Workspace' || method === 'AppService.WorkspaceDetails')
        return {...result,branchVersion:window.baseVersion};
      return result;
    };
  `,
  });
  await page.goto(url);
  const tree = page.getByRole('tree', { name: '工作区文件' });
  if (!(await tree.isVisible())) await page.locator('[data-left-view=files]').click();
  await tree.locator('[data-tree-file="main.ts"]').click();
  const pane = page.locator('[data-file-pane="main.ts"]');
  await pane.getByLabel('更改', { exact: true }).click();
  const editor = pane.locator('.monaco-diff-editor .editor.modified .monaco-editor').first();
  await editor.waitFor();
  const input = editor.locator('textarea');
  await input.focus();
  await input.press('ControlOrMeta+End');
  await page.keyboard.type('// local draft');
  await page.waitForFunction(
    (el) => el.innerText.replaceAll('\u00a0', ' ').includes('// local draft'),
    await editor.elementHandle(),
  );
  const identity = await editor.elementHandle();
  await page.evaluate(() => {
    window.blockBase = true;
    window.baseVersion = '2';
  });
  await page.getByRole('button', { name: '刷新工作区与会话历史' }).click();
  await page.waitForFunction(() => !!window.releaseBase);
  assert.equal(await identity.evaluate((el) => el.isConnected), true);
  await input.focus();
  await page.evaluate(() => window.releaseBase());
  await page.waitForFunction(() => window.baseReads >= 2);
  await page.waitForTimeout(100);
  assert.equal(await identity.evaluate((el) => el.isConnected), true);
  assert.equal(await input.evaluate((el) => el === document.activeElement), true);
  await input.press('ControlOrMeta+z');
  await page.waitForFunction(
    (el) => !el.innerText.replaceAll('\u00a0', ' ').includes('// local draft'),
    await editor.elementHandle(),
  );
});

test('a clean workspace keeps the commit draft editable and blocks empty commits', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.commits = [];
    window.mygo.callWith = async (method, ...args) => {
      if (method === 'AppService.GitRemoteStatus') {
        return { version: '1', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0 };
      }
      if (method === 'AppService.CommitChanges') window.commits.push(args);
      return call(method, ...args);
    };
  });
  await page.locator('[data-activity-item-id="changes"]').click();
  const panel = page.locator('[data-source-control-panel]');
  await panel.getByTestId('source-control-branch-status-line').waitFor({ state: 'attached' });
  const input = panel.getByRole('textbox', { name: '提交信息', exact: true });
  const commit = panel.getByRole('button', { name: '提交', exact: true });
  await input.fill('提前写好提交信息');
  assert.equal(await panel.getByText('没有更改', { exact: true }).count(), 0);
  assert.equal(await commit.isDisabled(), true);
  await input.press('ControlOrMeta+Enter');
  assert.equal(await input.inputValue(), '提前写好提交信息');
  assert.deepEqual(await page.evaluate(() => window.commits), []);
});

test('source control reports Git errors before HEAD is available and recovers on refresh', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  await page.locator('[data-activity-item-id="changes"]').click();
  const panel = page.locator('[data-right-sidebar-panel-card]');
  const changes = panel.locator('[data-source-control-panel]');
  await changes.waitFor();
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, ...args) => {
      const result = await call(method, ...args);
      if (method === 'AppService.Workspace' && window.gitWarning !== undefined) {
        return { ...result, branch: '', gitWarning: window.gitWarning };
      }
      return result;
    };
  });
  const refresh = page.getByRole('button', { name: '刷新工作区与会话历史' });
  for (const warning of ['无法读取 Git 仓库', '未安装 Git', '非 Git 项目', '']) {
    await page.evaluate((value) => (window.gitWarning = value), warning);
    await refresh.click();
    await panel.getByText(warning || '源代码管理仅适用于 Git 存储库', { exact: true }).waitFor();
    assert.equal(await changes.count(), 0);
  }
  await page.evaluate(() => delete window.gitWarning);
  await refresh.click();
  await changes.waitFor();
});
