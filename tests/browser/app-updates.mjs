import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

async function settings(t, enabled = true) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'dark', agent: 'codex' });
  await page.goto(url);
  await page.locator('[data-app-rail-item="account"]').waitFor();
  await page.evaluate((enabled) => {
    const state = {
      version: '0.1.0',
      enabled,
      automaticChecks: true,
      automaticDownloads: false,
      lastCheck: 0,
      availableVersion: '',
    };
    const base = window.mygo.callWith;
    const on = window.mygo.on;
    window.changes = [];
    window.mygo.on = (name, cb) => {
      if (name !== 'app-update-changed') return on(name, cb);
      window.updated = () => {
        state.availableVersion = '0.2.0';
        cb(true);
      };
      return () => {
        window.updated = null;
      };
    };
    window.mygo.callWith = async (method, args, ...rest) => {
      switch (method) {
        case 'AppService.AppUpdateStatus':
          return { ...state };
        case 'AppService.SetAppUpdateChecks':
          state.automaticChecks = args[0];
          break;
        case 'AppService.SetAppUpdateDownloads':
          state.automaticDownloads = args[0];
          break;
        case 'AppService.CheckForAppUpdates':
          break;
        default:
          return base(method, args, ...rest);
      }
      window.changes.push([method, ...args]);
    };
  }, enabled);
  await page.locator('[data-app-rail-item="account"]').click();
  await page.getByRole('menuitem', { name: /^设置/ }).first().click();
  await page.locator('[data-settings-nav="general"]').click();
  await page.getByText('当前版本 0.1.0').waitFor();
  return page;
}

test('Work 更新可手动检查、接收状态、切换后台检查和自动安装', async (t) => {
  const page = await settings(t);
  const checks = page.getByRole('switch', { name: '自动检查 Work 更新' });
  const downloads = page.getByRole('switch', { name: '自动下载并安装' });
  assert.equal(await checks.isChecked(), true);
  assert.equal(await downloads.isChecked(), false);
  await downloads.click();
  await page.locator('[aria-label="自动下载并安装"][aria-checked="true"]').waitFor();
  await checks.click();
  await page.locator('[aria-label="自动检查 Work 更新"][aria-checked="false"]').waitFor();
  assert.equal(await downloads.isDisabled(), true);
  await page.getByRole('button', { name: '检查更新', exact: true }).click();
  await page.evaluate(() => window.updated());
  await page.getByText('新版本 0.2.0 可用').waitFor();
  assert.deepEqual(await page.evaluate(() => window.changes), [
    ['AppService.SetAppUpdateDownloads', true],
    ['AppService.SetAppUpdateChecks', false],
    ['AppService.CheckForAppUpdates'],
  ]);
});
test('无法自行更新时显示安装渠道，隐藏无效开关', async (t) => {
  const page = await settings(t, false);
  await page.getByText(/当前安装无法自行更新/).waitFor();
  assert.equal(await page.getByRole('switch', { name: '自动检查 Work 更新' }).count(), 0);
  assert.equal(
    await page.getByRole('link', { name: '更新日志' }).getAttribute('href'),
    'https://github.com/ttt-white/work/releases',
  );
});
