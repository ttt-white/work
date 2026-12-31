import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
function setup() {
  const original = window.mygo.callWith;
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AppService.InspectWorkspaceSpace')
      return {
        merged: true,
        life: {
          created: 1,
          lastTask: 2,
          task: '开发',
          tasks: 1,
          active: false,
          ahead: 0,
          block: args[1] === 'two' ? '被忽略的文件' : '',
        },
      };
    if (method === 'AppService.PreflightWorktrees') throw new Error('状态已改变');
    const v = await original(method, args, opts);
    if (method === 'AppService.ListWorktrees' && args[0] === '/alpha')
      for (const name of ['one', 'two'])
        v.worktrees.push({ name, path: '/' + name, id: name, branch: name, removalKey: name, status: 'in-progress' });
    return v;
  };
}
test('工作树整批预检拦截，保留与项目提醒', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' +
      desktop +
      ')(' +
      JSON.stringify({ theme: 'dark', agent: 'codex', leftSidebarView: 'workspaces' }) +
      ');(' +
      setup +
      ')()',
  });
  await page.goto(url);
  await page.getByRole('button', { name: /资源管理器，/ }).click();
  await page.getByRole('tab', { name: '清理' }).click();
  await page.locator('[data-resource-cleanup]').getByText('清理', { exact: true }).click();
  await page.getByText('被忽略的文件', { exact: true }).waitFor();
  const box = (name) => page.getByRole('checkbox', { name, exact: true });
  assert.ok(await box('two').isDisabled());
  await page.getByRole('button', { name: '保留', exact: true }).first().click();
  assert.ok(await box('one').isDisabled());
  await page.getByText('取消保留').click();
  await page.getByLabel('项目提醒').first().selectOption('7');
  await page.getByText('已空闲 7 天以上').waitFor();
  await box('one').click();
  await page.getByRole('button', { name: '移除工作树' }).click();
  await page.getByText(/状态已改变/).waitFor();
});
