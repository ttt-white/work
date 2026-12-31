import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { activePane, newChat, newTab } from '../support/panes.mjs';
import { previewPage } from '../support/preview.mjs';

async function openMenu(page) {
  await newTab(page);
  const menu = page.getByRole('dialog', { name: '新建标签页' });
  const search = menu.getByRole('combobox');
  await search.waitFor();
  return { menu, search };
}

test('新标签菜单在历史索引失败后可重试，恢复完整会话并复用已打开的标签', async (t) => {
  const { page, url } = await previewPage(t);
  function history() {
    const record = {
      id: 'codex:12345678-abcd-1234-abcd-123456789abc',
      agent: 'codex',
      title: '历史测试：索引校验',
      firstPrompt: '打开历史记录',
      preview: '只有预览',
      previewRole: 'assistant',
      messages: [{ role: 'assistant', text: '只有预览' }],
      messageCount: 2,
      model: 'codex',
      projectPath: '/alpha',
      projectName: 'alpha',
      filePath: '/logs/entry.jsonl',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    let online = false;
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'AppService.SessionHistoryDepth') {
        if (!online) {
          online = true;
          throw new Error('索引暂不可用');
        }
        return [record];
      }
      if (method === 'AppService.SessionDetail') {
        if (args[0] !== record.filePath || args[1] !== record.agent) throw new Error('错误的历史来源');
        return {
          ...record,
          messages: [
            { role: 'user', markdown: '原始提问' },
            { role: 'assistant', markdown: '历史记录完整正文' },
          ],
        };
      }
      return call(method, args, ...rest);
    };
  }
  await page.addInitScript({
    content: '(' + desktop + ")({agent:'codex',theme:'light',leftSidebarView:'workspaces'});(" + history + ')()',
  });
  await page.goto(url);
  const { menu, search } = await openMenu(page);
  await search.fill('索引校验');
  await menu.getByRole('button', { name: '重试' }).click();
  await menu.getByRole('option', { name: /恢复历史会话.*索引校验/ }).waitFor();
  await search.fill('ALPHA 只有预览');
  await search.press('Enter');
  await activePane(page).getByText('历史记录完整正文', { exact: true }).first().waitFor();
  const opened = await activePane(page).getAttribute('data-tab-group-id');
  await newChat(page);
  const count = await page.locator('[data-tab-id]').count();
  const next = await openMenu(page);
  await next.search.fill('索引校验');
  assert.equal(await next.menu.getByRole('option').count(), 1);
  await next.menu.getByRole('option', { name: /切换标签页/ }).click();
  assert.equal(await activePane(page).getAttribute('data-tab-group-id'), opened);
  assert.equal(await page.locator('[data-tab-id]').count(), count);
});

test('新标签菜单拒绝非网页地址，确认后在外部打开并保留路径、查询和锚点', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { agent: 'codex', theme: 'light', leftSidebarView: 'workspaces' });
  await page.goto(url);
  const { menu, search } = await openMenu(page);
  const option = menu.getByRole('option', { name: /在浏览器中打开/ });
  for (const bad of [
    'javascript:alert(1)',
    'file:///tmp/test',
    'https://a:b@example.invalid',
    'https:///broken',
    'https://bad url',
  ]) {
    await search.fill(bad);
    assert.equal(await option.count(), 0);
    await search.press('Enter');
    assert.ok(await menu.isVisible());
  }
  const link = new URL('/TestPath?Case=Keep#SectionA', url).href;
  await page
    .context()
    .route('**/TestPath*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: 'Target page' }));
  await search.fill(link);
  await option.waitFor();
  assert.equal(page.context().pages().length, 1);
  const [target] = await Promise.all([page.context().waitForEvent('page', { timeout: 6000 }), search.press('Enter')]);
  await target.getByText('Target page').waitFor({ timeout: 6000 });
  assert.equal(target.url(), link);
  assert.equal(await target.evaluate(() => window.opener === null && !document.referrer), true);
  await menu.waitFor({ state: 'hidden' });
});
