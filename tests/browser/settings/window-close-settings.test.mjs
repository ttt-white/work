import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';
import { desktop } from '../support/desktop.mjs';

function closeSettingsFixture() {
  const original = window.mygo.callWith.bind(window.mygo);
  const listeners = new Map();
  window.mygo.on = (name, listener) => {
    const entries = listeners.get(name) ?? new Set();
    entries.add(listener);
    listeners.set(name, entries);
    return () => entries.delete(listener);
  };
  window.emitCloseSettings = (settings) => listeners.get('window-close-changed')?.forEach((listener) => listener(settings));
  let settings = JSON.parse(localStorage.getItem('fixture-window-close') ?? '{"mode":"quit","revision":0}');
  window.closeSettingsSaves = [];
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'AppService.GetWindowCloseSettings') return { ...settings };
    if (method === 'AppService.SetWindowCloseMode') {
      if (window.failCloseSettings) throw Error('无法保存窗口关闭设置');
      settings = { mode: args[0], revision: settings.revision + 1 };
      window.closeSettingsSaves.push(args[0]);
      localStorage.setItem('fixture-window-close', JSON.stringify(settings));
      window.emitCloseSettings(settings);
      return { ...settings };
    }
    return original(method, args, opts);
  };
}

async function open(t, remote = false) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await page.addInitScript(closeSettingsFixture);
  await page.goto(url + (remote ? '?remote=host&hostOS=darwin&hostName=Office' : ''));
  const settings = async () => {
    await page.locator('[data-app-rail-item="account"]').click();
    await page.locator('[data-settings-nav="general"]').click();
  };
  await settings();
  return { page, settings, choice: page.getByRole('combobox', { name: '关闭窗口时', exact: true }) };
}

test('关闭窗口设置可保存、重载，并保留保存失败前的选择', async (t) => {
  const { page, choice, settings } = await open(t);
  await choice.getByText('直接退出', { exact: true }).waitFor();
  await choice.click();
  await page.getByRole('option', { name: '后台运行', exact: true }).click();
  await choice.getByText('后台运行', { exact: true }).waitFor();
  await page.getByText('隐藏窗口并继续执行任务，可通过 Dock 或系统托盘重新打开。', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.closeSettingsSaves), ['background']);
  await page.reload();
  await settings();
  await choice.getByText('后台运行', { exact: true }).waitFor();
  await page.evaluate(() => {
    window.failCloseSettings = true;
  });
  await choice.click();
  await page.getByRole('option', { name: '直接退出', exact: true }).click();
  await page.getByText('无法保存窗口关闭设置', { exact: true }).waitFor();
  await choice.getByText('后台运行', { exact: true }).waitFor();
});

test('窗口关闭设置接收其他窗口的更新并忽略旧版本', async (t) => {
  const { page, choice } = await open(t);
  await choice.getByText('直接退出', { exact: true }).waitFor();
  await page.evaluate(() => window.emitCloseSettings({ mode: 'background', revision: 3 }));
  await choice.getByText('后台运行', { exact: true }).waitFor();
  await page.evaluate(() => window.emitCloseSettings({ mode: 'quit', revision: 2 }));
  assert.equal(await choice.innerText(), '后台运行');
});
