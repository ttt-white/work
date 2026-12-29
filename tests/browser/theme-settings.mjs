import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

async function appearance(t, theme = 'light', system = 'light') {
  const { page, url } = await previewPage(t);
  await page.emulateMedia({ colorScheme: system });
  await page.addInitScript({
    content: `(() => {
      const saved = localStorage.getItem('work-shell-preferences');
      (${desktop})(${JSON.stringify({ theme, agent: 'codex' })});
      if (saved) localStorage.setItem('work-shell-preferences', saved);
    })()`,
  });
  await page.goto(url);
  await openAppearance(page);
  return page;
}

async function openAppearance(page) {
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=appearance]').click();
  await page.getByRole('combobox', { name: '外观模式', exact: true }).waitFor();
}

async function select(page, name) {
  await page.getByRole('combobox', { name: '外观模式', exact: true }).click();
  await page.getByRole('option', { name, exact: true }).click();
}

async function resolved(page, theme) {
  await page.waitForFunction(
    (theme) =>
      document.documentElement.classList.contains('dark') === (theme === 'dark') &&
      document.documentElement.style.colorScheme === theme &&
      document.querySelector('.app-layout')?.getAttribute('data-theme') === theme,
    theme,
  );
}

const preferences = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('work-shell-preferences')));

test('旧版主题偏好保留，手动选择立即生效并在重新打开后恢复', async (t) => {
  const page = await appearance(t, 'dark', 'light');
  await resolved(page, 'dark');
  assert.match(await page.getByRole('combobox', { name: '外观模式' }).innerText(), /深色/);
  await select(page, '浅色');
  await resolved(page, 'light');
  assert.equal((await preferences(page)).themeMode, 'light');
  await select(page, '深色');
  await resolved(page, 'dark');
  await page.reload();
  await openAppearance(page);
  await resolved(page, 'dark');
  assert.equal((await preferences(page)).themeMode, 'dark');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await resolved(page, 'dark');
});

test('跟随系统动态切换并持久保存，手动选择相同外观后停止跟随', async (t) => {
  const page = await appearance(t, 'light', 'dark');
  await select(page, '跟随系统');
  await resolved(page, 'dark');
  assert.equal((await preferences(page)).themeMode, 'system');
  await page.emulateMedia({ colorScheme: 'light' });
  await resolved(page, 'light');
  await page.reload();
  await openAppearance(page);
  await resolved(page, 'light');
  assert.match(await page.getByRole('combobox', { name: '外观模式' }).innerText(), /跟随系统/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await resolved(page, 'dark');
  await select(page, '深色');
  assert.equal((await preferences(page)).themeMode, 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await resolved(page, 'dark');
});

test('快捷切换退出跟随系统，窄窗主题选择器可用', async (t) => {
  const page = await appearance(t, 'light', 'light');
  await select(page, '跟随系统');
  await page.locator('[data-app-rail-item=workspaces]').click();
  await page.getByRole('button', { name: '切换到深色主题', exact: true }).first().click();
  await resolved(page, 'dark');
  assert.equal((await preferences(page)).themeMode, 'dark');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await resolved(page, 'dark');
  await openAppearance(page);
  await page.setViewportSize({ width: 560, height: 760 });
  await select(page, '跟随系统');
  await resolved(page, 'light');
  const control = await page.getByRole('combobox', { name: '外观模式' }).boundingBox();
  assert(control && control.x >= 0 && control.x + control.width <= 560);
});

test('六款风格主题覆盖完整界面，支持深浅切换、恢复经典并保存选择', async (t) => {
  const page = await appearance(t);
  const styles = [
    ['经典', 'default'],
    ['科技风', 'technology'],
    ['玫瑰色', 'rose'],
    ['暮光紫', 'violet'],
    ['森林绿', 'forest'],
    ['暖沙金', 'sand'],
  ];
  const group = page.getByRole('radiogroup', { name: '风格主题', exact: true });
  assert.equal(await group.getByRole('radio').count(), 6);
  const read = () =>
    page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return ['--background', '--foreground', '--sidebar', '--primary'].map((key) => style.getPropertyValue(key).trim());
    });
  const original = await read();
  const palettes = new Set();
  for (const [name, id] of styles.slice(1)) {
    await group.getByRole('radio', { name, exact: true }).click();
    await page.waitForFunction((id) => document.querySelector('.app-layout')?.getAttribute('data-theme-style') === id, id);
    assert.equal((await preferences(page)).themeStyle, id);
    const light = await read();
    assert(light.every((color, i) => color !== original[i]));
    palettes.add(light.join());
    await select(page, '深色');
    await resolved(page, 'dark');
    assert.notDeepEqual(await read(), light);
    assert.equal((await preferences(page)).themeStyle, id);
    await select(page, '浅色');
    await resolved(page, 'light');
  }
  assert.equal(palettes.size, 5);
  await group.getByRole('radio', { name: '经典', exact: true }).click();
  assert.deepEqual(await read(), original);
  await group.getByRole('radio', { name: '玫瑰色', exact: true }).click();
  const rose = await read();
  await page.reload();
  await openAppearance(page);
  assert.deepEqual(await read(), rose);
  assert.equal(await group.getByRole('radio', { name: '玫瑰色', exact: true }).getAttribute('aria-checked'), 'true');
});

test('风格主题随系统切换，窄窗展示预览卡片并支持键盘选择', async (t) => {
  const page = await appearance(t);
  const group = page.getByRole('radiogroup', { name: '风格主题', exact: true });
  await group.getByRole('radio', { name: '科技风', exact: true }).click();
  await select(page, '跟随系统');
  const background = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--background'));
  const light = await background();
  await page.emulateMedia({ colorScheme: 'dark' });
  await resolved(page, 'dark');
  assert.notEqual(await background(), light);
  assert.equal((await preferences(page)).themeStyle, 'technology');
  await page.setViewportSize({ width: 560, height: 860 });
  const tech = group.getByRole('radio', { name: '科技风', exact: true });
  await tech.focus();
  await tech.press('ArrowRight');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('work-shell-preferences')).themeStyle === 'rose');
  for (const card of await group.getByRole('radio').all()) {
    const box = await card.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 560);
  }
  if (process.env.WORK_THEME_SHOTS) {
    await mkdir(process.env.WORK_THEME_SHOTS, { recursive: true });
    await page.screenshot({ path: process.env.WORK_THEME_SHOTS + '/rose-dark-narrow.png', animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: process.env.WORK_THEME_SHOTS + '/rose-dark.png', animations: 'disabled' });
    await page.emulateMedia({ colorScheme: 'light' });
    await resolved(page, 'light');
    await page.screenshot({ path: process.env.WORK_THEME_SHOTS + '/rose-light.png', animations: 'disabled' });
  }
});
