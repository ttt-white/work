import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

function awakeDesktop() {
  const listeners = new Set();
  let status = {
    mode: 'off',
    screen: false,
    active: false,
    revision: 1,
    lidSupported: true,
    lidEnabled: false,
    lidPending: false,
    lidActive: false,
    lidError: '',
  };
  window.awakeChange = (change) => {
    status = { ...status, ...change, revision: status.revision + 1 };
    listeners.forEach((listener) => listener(status));
    return status;
  };
  window.mygo.on = (name, listener) => {
    if (name === 'awake-changed') listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const call = window.mygo.callWith;
  window.mygo.callWith = async (method, args, ...rest) => {
    if (method === 'AppService.GetAwakeStatus') return status;
    if (method === 'AppService.SetAwakeMode') {
      const [mode, screen] = args;
      const lidEnabled = mode !== 'off' && status.lidEnabled;
      return window.awakeChange({ mode, screen, active: mode === 'on', lidEnabled, lidActive: lidEnabled && mode === 'on' });
    }
    if (method === 'AppService.SetAwakeLid') {
      return window.awakeChange({ lidEnabled: args[0], lidPending: args[0], lidActive: false, lidError: '' });
    }
    return call(method, args, ...rest);
  };
}

test('合盖保持联网跟随防休眠模式，授权结果在菜单与设置同步', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({ content: '(' + desktop + ")({theme:'light',agent:'pi'}); (" + awakeDesktop + ')();' });
  await page.goto(url);
  const trigger = page.locator('[data-awake-trigger]');
  const menu = page.locator('[data-awake-menu]');
  const lid = menu.getByRole('menuitemcheckbox', { name: /合盖保持联网/ });
  await trigger.click();
  assert.equal(await lid.getAttribute('aria-disabled'), 'true');
  await menu.getByRole('menuitemradio', { name: /^智能体/ }).click();
  await trigger.click();
  await lid.click();
  await trigger.click();
  await menu.getByText(/正在申请授权/).waitFor();
  assert.equal(await lid.getAttribute('aria-disabled'), 'true');
  await page.evaluate(() => window.awakeChange({ lidPending: false, lidEnabled: false, lidError: '未获授权' }));
  await menu.getByText('未获授权').waitFor();
  assert.equal(await lid.getAttribute('aria-checked'), 'false');
  await lid.click();
  await page.evaluate(() => window.awakeChange({ lidPending: false }));
  await trigger.click();
  await menu.getByText('等待智能体开始工作').waitFor();
  await page.evaluate(() => window.awakeChange({ active: true, lidActive: true }));
  await menu.getByText(/已生效/).waitFor();
  assert.equal(await lid.getAttribute('aria-checked'), 'true');
  assert.equal(await menu.getByRole('menuitemcheckbox', { name: /保持屏幕常亮/ }).getAttribute('aria-checked'), 'false');
  if (process.env.AWAKE_SHOTS) await menu.screenshot({ animations: 'disabled', path: process.env.AWAKE_SHOTS + '/awake.png' });
  await page.keyboard.press('Escape');
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="agents"]').click();
  const toggle = page.getByRole('switch', { name: '合盖保持联网' });
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  if (process.env.AWAKE_SHOTS) {
    await page
      .locator('section')
      .filter({ has: toggle })
      .screenshot({ animations: 'disabled', path: process.env.AWAKE_SHOTS + '/settings.png' });
  }
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await page.getByRole('group', { name: '防止电脑休眠' }).getByRole('button', { name: '关闭' }).click();
  assert.equal(await toggle.isDisabled(), true);
  await page.evaluate(() => window.awakeChange({ lidSupported: false }));
  await toggle.waitFor({ state: 'detached' });
});
