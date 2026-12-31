import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

async function setup(t, theme) {
  const { page, url } = await previewPage(t);
  await page.setViewportSize({ width: 1376, height: 880 });
  await page.addInitScript(desktop, { theme, agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  await page.locator('[data-native-chat-prompt-editor]').first().waitFor();
  return page;
}

const rails = '[data-app-rail-item=automations]';
const light = (el) => el.style.getPropertyValue('--reflection-at');
const environment = () => getComputedStyle(document.querySelector('.app-layout')).backgroundImage;
if (process.env.WORK_PREVIEW_BROWSER === 'chromium') {
  test('系统透明度与对比度偏好即时停用反光，恢复后重新跟随指针', async (t) => {
    const page = await setup(t, 'light');
    const cdp = await page.context().newCDPSession(page);
    const button = page.locator(rails);
    for (const [name, value] of [
      ['prefers-reduced-transparency', 'reduce'],
      ['prefers-contrast', 'more'],
      ['forced-colors', 'active'],
    ]) {
      await button.hover();
      await page.waitForFunction((sel) => document.querySelector(sel).style.getPropertyValue('--reflection-at'), rails);
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name, value }] });
      await page.waitForFunction((sel) => !document.querySelector(sel).style.getPropertyValue('--reflection-at'), rails);
      assert.equal(await page.evaluate(environment), 'none');
      await page.mouse.move(500, 200);
      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.app-layout')).backgroundImage !== 'none');
    }
    await button.hover();
    await page.waitForFunction((sel) => document.querySelector(sel).style.getPropertyValue('--reflection-at'), rails);
  });
}
async function screenshot(page, name) {
  if (!process.env.WORK_GLASS_SHOTS) return;
  await mkdir(process.env.WORK_GLASS_SHOTS, { recursive: true });
  await page.screenshot({ path: process.env.WORK_GLASS_SHOTS + '/' + name + '.png', animations: 'disabled' });
}
for (const theme of ['light', 'dark']) {
  test(theme + ' 液态玻璃导航随指针反光、按帧合并，保持输入和布局位置', async (t) => {
    const page = await setup(t, theme);
    const button = page.locator(rails);
    const rect = await button.boundingBox();
    const editor = page.locator('[data-native-chat-prompt-editor]').first();
    await editor.fill('保留未发出的草稿');
    assert.match(await page.evaluate(environment), /radial-gradient/);
    await page.mouse.move(rect.x + 5, rect.y + 6);
    await page.waitForFunction((sel) => document.querySelector(sel).style.getPropertyValue('--reflection-at'), rails);
    const first = await button.evaluate(light);
    const reflections = await button.evaluate(async (el) => {
      const rect = el.getBoundingClientRect();
      let writes = 0;
      const watch = new MutationObserver((events) => {
        writes += events.length;
      });
      watch.observe(el, { attributeFilter: ['style'] });
      for (let i = 0; i < 120; i++)
        el.dispatchEvent(
          new PointerEvent('pointermove', { pointerType: 'mouse', clientX: rect.left + 6 + i / 8, clientY: rect.top + 12 }),
        );
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      watch.disconnect();
      return writes;
    });
    assert.equal(reflections, 1);
    assert.notEqual(await button.evaluate(light), first);
    assert.match(await button.evaluate((el) => getComputedStyle(el).backgroundImage), /radial-gradient/);
    assert.deepEqual(await button.boundingBox(), rect);
    assert.equal(await editor.evaluate((el) => el.contains(document.activeElement)), true);
    await page.mouse.move(500, 200);
    assert.equal(await button.evaluate(light), '');
    assert.equal(await editor.innerText(), '保留未发出的草稿');
    await editor.fill('');
    await screenshot(page, theme + '-workspace');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await button.hover();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await button.evaluate(light), '');
    assert.equal(
      await button
        .locator('svg')
        .first()
        .evaluate((el) => getComputedStyle(el).translate),
      'none',
    );
    await page.locator('[data-app-rail-item=account]').click();
    await page.locator('[data-settings-nav=appearance]').click();
    const select = page.getByRole('combobox', { name: '外观模式' });
    await select.click();
    await page.locator('[data-slot=select-content]:visible').waitFor();
    await screenshot(page, theme + '-appearance');
    await page.keyboard.press('Escape');
    await page.getByRole('switch', { name: '透明效果', exact: true }).click();
    assert.equal(await page.evaluate(environment), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await button.hover();
    assert.equal(await button.evaluate(light), '');
    await screenshot(page, theme + '-opaque');
  });
}
