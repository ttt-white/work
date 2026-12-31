import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { desktop } from '../support/desktop.mjs';
import { sampleCatalog } from '../support/plugin-catalog.mjs';
import { previewPage } from '../support/preview.mjs';

const styles = [
  ['经典', 'default'],
  ['科技风', 'technology'],
  ['玫瑰色', 'rose'],
  ['暮光紫', 'violet'],
  ['森林绿', 'forest'],
  ['暖沙金', 'sand'],
  ['液态玻璃', 'liquid-glass'],
  ['雾面磨砂', 'frosted-glass'],
  ['柔光陶瓷', 'porcelain'],
];

function themePlugin({ release, assets }) {
  const host = window.mygo.callWith;
  const state = (window.themePluginState = {
    project: '/alpha',
    identity: 'alpha',
    epoch: '1',
    installed: [{ current: release, enabled: true, settings: {}, grants: [], trusted: false, running: false }],
    bundles: [],
    catalogs: [],
    selected: {},
    logs: [],
    checked: 0,
    checking: false,
    autoCheck: false,
  });
  window.mygo.callWith = async (method, args, ...rest) => {
    if (method === 'PluginService.List') return structuredClone(state);
    if (method === 'PluginService.Asset') return assets[[args[0], args[2], args[3]].join('/')];
    if (method === 'PluginService.SelectAppearance') {
      return args[0].map((change) => {
        if ((state.selected[change.kind] ?? '') !== change.expected) throw Error('主题选择已变化');
        if (change.target) state.selected[change.kind] = change.target;
        else delete state.selected[change.kind];
        return { ...change, expected: change.target, target: change.expected };
      });
    }
    if (method === 'PluginService.Select') {
      if (args[3]) state.selected[args[2]] = args[0] + '/' + args[3];
      else delete state.selected[args[2]];
      return;
    }
    return host(method, args, ...rest);
  };
}

async function appearance(t, theme = 'light', system = 'light', { preferences = {}, plugin = false } = {}) {
  const { page, url } = await previewPage(t);
  await page.emulateMedia({ colorScheme: system });
  const catalog = plugin ? sampleCatalog() : null;
  const pluginData = catalog && {
    release: catalog.packages.find(({ manifest }) => manifest.key === 'demo.dark-theme'),
    assets: catalog.assets,
  };
  await page.addInitScript({
    content: `(() => {
      const saved = localStorage.getItem('work-shell-preferences');
      (${desktop})(${JSON.stringify({ theme, agent: 'codex' })});
      if (saved) localStorage.setItem('work-shell-preferences', saved);
      else localStorage.setItem('work-shell-preferences', JSON.stringify({
        ...JSON.parse(localStorage.getItem('work-shell-preferences')),
        ...${JSON.stringify(preferences)}
      }));
      ${pluginData ? `(${themePlugin})(${JSON.stringify(pluginData)});` : ''}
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

async function materialResolved(page, material, reduced = false) {
  await page.waitForFunction(
    ({ material, reduced }) =>
      [document.documentElement, document.querySelector('.app-layout')].every(
        (node) =>
          node &&
          node.getAttribute('data-work-material') === material &&
          node.getAttribute('data-work-transparency') === (reduced ? 'reduced' : null),
      ),
    { material, reduced },
  );
}

async function floatingMaterial(page) {
  await page.getByRole('combobox', { name: '外观模式', exact: true }).click();
  const popup = page.locator('[data-slot=select-content]:visible');
  await popup.waitFor();
  const material = await popup.evaluate((node) => {
    const style = getComputedStyle(node);
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--work-material-solid)';
    node.append(probe);
    const solid = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      background: style.backgroundColor,
      filter: style.backdropFilter || style.webkitBackdropFilter || 'none',
      blur: style.getPropertyValue('--work-material-blur').trim(),
      solid,
      supported: CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'),
    };
  });
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  return material;
}

async function materialScreenshot(page, style, mode) {
  if (!process.env.WORK_THEME_SHOTS || !['liquid-glass', 'frosted-glass', 'porcelain'].includes(style)) return;
  await mkdir(process.env.WORK_THEME_SHOTS, { recursive: true });
  await page.locator(`[data-theme-style-option="${style}"]`).screenshot({
    path: `${process.env.WORK_THEME_SHOTS}/${style}-${mode}-preview.png`,
    animations: 'disabled',
  });
  await page.getByRole('combobox', { name: '外观模式', exact: true }).click();
  const popup = page.locator('[data-slot=select-content]:visible');
  await popup.waitFor();
  await page.screenshot({ path: `${process.env.WORK_THEME_SHOTS}/${style}-${mode}-floating.png`, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
}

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

test('九款紧凑文字色点主题覆盖完整界面，支持深浅切换、恢复经典并保存选择', async (t) => {
  const page = await appearance(t);
  const group = page.getByRole('radiogroup', { name: '风格主题', exact: true });
  assert.equal(await group.getByRole('radio').count(), styles.length);
  for (const [name] of styles) {
    const option = group.getByRole('radio', { name, exact: true });
    assert.equal(await option.innerText(), name);
    const shape = await option.evaluate((node) => {
      const swatch = node.querySelector('span[aria-hidden=true]');
      const box = node.getBoundingClientRect();
      const dot = swatch?.getBoundingClientRect();
      return {
        height: box.height,
        dotWidth: dot?.width,
        dotHeight: dot?.height,
        dotChildren: swatch?.childElementCount,
        color: swatch ? getComputedStyle(swatch).backgroundColor : '',
      };
    });
    assert.ok(shape.height >= 28 && shape.height <= 44);
    assert.equal(shape.dotWidth, 12);
    assert.equal(shape.dotHeight, 12);
    assert.equal(shape.dotChildren, 0);
    assert.notEqual(shape.color, 'rgba(0, 0, 0, 0)');
  }
  assert.equal(await group.locator('[style*="--preview-"], [data-theme-material-preview]').count(), 0);
  const read = () =>
    page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return ['--background', '--foreground', '--sidebar', '--primary'].map((key) => style.getPropertyValue(key).trim());
    });
  assert.equal(await group.getByRole('radio', { checked: true }).innerText(), '液态玻璃');
  await materialResolved(page, 'liquid');
  await group.getByRole('radio', { name: '经典', exact: true }).click();
  await materialResolved(page, null);
  const original = await read();
  const palettes = new Set();
  for (const [name, id] of styles.slice(1)) {
    await group.getByRole('radio', { name, exact: true }).click();
    await page.waitForFunction((id) => document.querySelector('.app-layout')?.getAttribute('data-theme-style') === id, id);
    assert.equal((await preferences(page)).themeStyle, id);
    const light = await read();
    assert.notDeepEqual(light, original);
    palettes.add(light.join());
    await materialScreenshot(page, id, 'light');
    await select(page, '深色');
    await resolved(page, 'dark');
    assert.notDeepEqual(await read(), light);
    assert.equal((await preferences(page)).themeStyle, id);
    await materialScreenshot(page, id, 'dark');
    await select(page, '浅色');
    await resolved(page, 'light');
  }
  assert.equal(palettes.size, styles.length - 1);
  await page.reload();
  await openAppearance(page);
  await materialResolved(page, 'porcelain');
  assert.equal(await group.getByRole('radio', { name: '柔光陶瓷', exact: true }).getAttribute('aria-checked'), 'true');
  await group.getByRole('radio', { name: '经典', exact: true }).click();
  assert.deepEqual(await read(), original);
  await group.getByRole('radio', { name: '玫瑰色', exact: true }).click();
  const rose = await read();
  await page.reload();
  await openAppearance(page);
  assert.deepEqual(await read(), rose);
  assert.equal(await group.getByRole('radio', { name: '玫瑰色', exact: true }).getAttribute('aria-checked'), 'true');
});

test('风格主题随系统切换，窄窗文字色点选项保持紧凑并支持键盘选择', async (t) => {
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
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '玫瑰色');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('work-shell-preferences')).themeStyle === 'rose');
  await group.getByRole('radio', { name: '暖沙金', exact: true }).focus();
  for (const [name, material] of [
    ['液态玻璃', 'liquid'],
    ['雾面磨砂', 'frosted'],
    ['柔光陶瓷', 'porcelain'],
  ]) {
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((name) => document.activeElement?.getAttribute('aria-label') === name, name);
    await page.keyboard.press('Space');
    await materialResolved(page, material);
    assert.equal(await group.getByRole('radio', { name, exact: true }).getAttribute('aria-checked'), 'true');
  }
  for (const option of await group.getByRole('radio').all()) {
    const box = await option.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 560);
    assert.ok(box.height >= 28 && box.height <= 44);
  }
  if (process.env.WORK_THEME_SHOTS) {
    await mkdir(process.env.WORK_THEME_SHOTS, { recursive: true });
    await page.screenshot({ path: process.env.WORK_THEME_SHOTS + '/porcelain-dark-narrow.png', animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: process.env.WORK_THEME_SHOTS + '/porcelain-dark.png', animations: 'disabled' });
    await page.emulateMedia({ colorScheme: 'light' });
    await resolved(page, 'light');
    await page.screenshot({ path: process.env.WORK_THEME_SHOTS + '/porcelain-light.png', animations: 'disabled' });
  }
});

test('透明效果默认启用，键盘关闭后使用实色并保留主题及重新打开偏好', async (t) => {
  const page = await appearance(t);
  const toggle = page.getByRole('switch', { name: '透明效果', exact: true });
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  assert.match(
    await toggle.evaluate((node) => document.getElementById(node.getAttribute('aria-describedby'))?.textContent ?? ''),
    /实色背景帮助阅读/,
  );
  await page.getByRole('radio', { name: '液态玻璃', exact: true }).click();
  await materialResolved(page, 'liquid');
  const glass = await floatingMaterial(page);
  if (glass.supported) {
    assert.ok(parseFloat(glass.blur) > 0);
    assert.ok(glass.filter.includes('blur(' + glass.blur + ')'));
    assert.notEqual(glass.background, glass.solid);
  }
  await toggle.focus();
  await page.keyboard.press('Space');
  await materialResolved(page, 'liquid', true);
  assert.equal((await preferences(page)).transparencyEffects, false);
  const reduced = await floatingMaterial(page);
  assert.equal(reduced.filter, 'none');
  assert.equal(reduced.background, reduced.solid);
  await select(page, '深色');
  await resolved(page, 'dark');
  await page.reload();
  await openAppearance(page);
  await materialResolved(page, 'liquid', true);
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.equal((await preferences(page)).themeStyle, 'liquid-glass');
  const restored = await floatingMaterial(page);
  assert.equal(restored.filter, 'none');
  assert.equal(restored.background, restored.solid);
  await page.getByRole('radio', { name: '雾面磨砂', exact: true }).click();
  await materialResolved(page, 'frosted', true);
  await toggle.click();
  await materialResolved(page, 'frosted');
  assert.equal((await preferences(page)).transparencyEffects, true);
  const frosted = await floatingMaterial(page);
  if (frosted.supported) {
    assert.ok(parseFloat(frosted.blur) > 0);
    assert.ok(frosted.filter.includes('blur(' + frosted.blur + ')'));
  }
  await page.getByRole('radio', { name: '柔光陶瓷', exact: true }).click();
  await materialResolved(page, 'porcelain');
  const porcelain = await floatingMaterial(page);
  assert.equal(porcelain.filter, 'none');
  assert.equal(porcelain.background, porcelain.solid);
  await page.getByRole('radio', { name: '经典', exact: true }).click();
  await materialResolved(page, null);
  assert.equal((await floatingMaterial(page)).filter, 'none');
});

test('已关闭透明效果的旧偏好保持，插件主题移除内置材质且可恢复风格', async (t) => {
  const page = await appearance(t, 'light', 'light', {
    preferences: { themeStyle: 'liquid-glass', transparencyEffects: false },
    plugin: true,
  });
  const toggle = page.getByRole('switch', { name: '透明效果', exact: true });
  await materialResolved(page, 'liquid', true);
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await select(page, /^Dark Default/);
  await resolved(page, 'dark');
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--background') === '#0d1117');
  await materialResolved(page, null, true);
  assert.equal(await page.getByRole('radio', { checked: true }).count(), 0);
  assert.equal((await preferences(page)).themeStyle, 'liquid-glass');
  assert.equal((await preferences(page)).transparencyEffects, false);
  await page.getByRole('radio', { name: '雾面磨砂', exact: true }).click();
  await materialResolved(page, 'frosted', true);
  assert.equal(await page.evaluate(() => window.themePluginState.selected.themes), undefined);
  const surface = await floatingMaterial(page);
  assert.equal(surface.filter, 'none');
  assert.equal(surface.background, surface.solid);
  await toggle.click();
  await materialResolved(page, 'frosted');
  await select(page, /^Dark Default/);
  await materialResolved(page, null);
  await select(page, '浅色');
  await materialResolved(page, 'frosted');
  assert.equal((await preferences(page)).themeStyle, 'frosted-glass');
  assert.equal((await preferences(page)).transparencyEffects, true);
});

test('支持该媒体特性的浏览器在减少透明度时使用实色浮层', async (t) => {
  if (process.env.WORK_PREVIEW_BROWSER !== 'chromium') {
    t.skip('WebKit 使用上方手动透明效果偏好测试，不假定宿主提供系统减少透明度媒体特性');
    return;
  }
  const page = await appearance(t, 'light', 'light', { preferences: { themeStyle: 'liquid-glass' } });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: 'light' },
      { name: 'prefers-reduced-transparency', value: 'reduce' },
    ],
  });
  assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches), true);
  await materialResolved(page, 'liquid');
  const reduced = await floatingMaterial(page);
  assert.equal(reduced.filter, 'none');
  assert.equal(reduced.background, reduced.solid);
  assert.equal(await page.getByRole('switch', { name: '透明效果', exact: true }).getAttribute('aria-checked'), 'true');
});

test('高对比度与强制颜色模式保留可读实色浮层和边界', async (t) => {
  if (process.env.WORK_PREVIEW_BROWSER !== 'chromium') {
    t.skip('使用 Chromium CDP 验证对比度和强制颜色媒体回退');
    return;
  }
  const page = await appearance(t, 'light', 'light', { preferences: { themeStyle: 'frosted-glass' } });
  const session = await page.context().newCDPSession(page);
  for (const [feature, value] of [
    ['prefers-contrast', 'more'],
    ['forced-colors', 'active'],
  ]) {
    await session.send('Emulation.setEmulatedMedia', { features: [{ name: feature, value }] });
    assert.equal(await page.evaluate((query) => matchMedia(query).matches, `(${feature}: ${value})`), true);
    await materialResolved(page, 'frosted');
    const material = await floatingMaterial(page);
    assert.equal(material.filter, 'none');
    assert.equal(material.background, material.solid);
    await page.getByRole('combobox', { name: '外观模式', exact: true }).click();
    const popup = page.locator('[data-slot=select-content]:visible');
    const boundary = await popup.evaluate((node) => {
      const style = getComputedStyle(node);
      return { border: parseFloat(style.borderTopWidth), borderColor: style.borderTopColor, background: style.backgroundColor };
    });
    assert.ok(boundary.border >= 1);
    assert.notEqual(boundary.borderColor, boundary.background);
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
  }
});
