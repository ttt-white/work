import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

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
