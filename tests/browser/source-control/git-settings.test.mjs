import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

async function openGitSettings(t, theme) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme, agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="git"]').click();
  const settings = page.locator('[data-settings-page]');
  await settings.getByRole('heading', { name: 'Git 与代码审查' }).waitFor();
  return { page, settings };
}

test('Git 选项在窄窗口中换行，切换前缀和审查偏好后保留设置', async (t) => {
  const { page, settings } = await openGitSettings(t, 'light');
  const prefix = settings.getByRole('radiogroup', { name: '分支前缀' });
  const title = settings.getByText('分支前缀', { exact: true });
  const option = (name) => settings.getByRole('radio', { name, exact: true });
  assert.ok((await prefix.boundingBox()).x > (await title.boundingBox()).x);
  await page.setViewportSize({ width: 480, height: 740 });
  const label = await title.boundingBox();
  assert.ok((await prefix.boundingBox()).y >= label.y + label.height);
  await option('自定义').click();
  const input = settings.getByRole('textbox', { name: '自定义分支前缀' });
  await input.fill('bad name');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  await input.fill('team///dev/');
  await settings.getByText('team/dev/feature', { exact: true }).waitFor();
  await option('无').click();
  await input.waitFor({ state: 'hidden' });
  await option('自定义').click();
  assert.equal(await input.inputValue(), 'team///dev/');
  await option('已暂存优先').click();
  await option('分支上游').click();
  await option('分支上游').click();
  await settings.locator('[data-settings-nav="general"]').click();
  await settings.locator('[data-settings-nav="git"]').click();
  for (const name of ['自定义', '已暂存优先', '分支上游']) assert.ok(await option(name).isChecked());
  assert.ok(await prefix.evaluate((el) => el.scrollWidth <= el.clientWidth));
});

test('搜索可展开分支模板，收起 AI 操作仍保留草稿和离开确认', async (t) => {
  const { page, settings } = await openGitSettings(t, 'dark');
  const search = settings.getByRole('textbox', { name: '搜索设置' });
  await search.fill('firstPrompt');
  const template = settings.getByRole('textbox', { name: '分支名称命令模板' });
  await template.fill('{basePrompt} {firstPrompt}');
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await search.clear();
  await settings.getByRole('button', { name: /分支名称命令模板.*自定义/ }).click();
  assert.equal(await template.inputValue(), '{basePrompt} {firstPrompt}');
  const recipe = settings.locator('#source-control-ai-resolve-conflicts');
  const toggle = recipe.getByRole('button', { name: /^解决冲突/ });
  const prompt = recipe.getByRole('textbox', { name: '提示词模板' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.click();
  await prompt.fill('{basePrompt} 请补充测试');
  await toggle.click();
  await toggle.getByText('未保存').waitFor();
  await settings.getByRole('button', { name: '关闭设置' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
  await toggle.click();
  assert.equal(await prompt.inputValue(), '{basePrompt} 请补充测试');
  await recipe.getByRole('button', { name: '保存', exact: true }).click();
  await recipe.getByText('已保存').waitFor();
  await settings.getByRole('button', { name: '关闭设置' }).click();
  await settings.waitFor({ state: 'hidden' });
});
