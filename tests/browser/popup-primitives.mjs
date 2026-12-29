import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import tailwindcss from '@tailwindcss/vite';
import { build, preview } from 'vite';
import { chromium, webkit } from 'playwright';
import { openingTime } from './support/popup-timing.mjs';
import { auditPopups } from './support/popup-audit.mjs';

let directory, server, browser;
before(
  async () => {
    directory = await mkdtemp(join(tmpdir(), 'work-popup-primitives-'));
    await build({
      configFile: false,
      logLevel: 'silent',
      plugins: [tailwindcss()],
      resolve: { alias: { '@': resolve('src') }, dedupe: ['react', 'react-dom'] },
      build: { outDir: directory, rolldownOptions: { input: resolve('tests/fixtures/popups.html') } },
    });
    server = await preview({
      configFile: false,
      logLevel: 'silent',
      build: { outDir: directory },
      preview: { host: '127.0.0.1', port: 0 },
    });
    const chromiumMode = process.env.WORK_PREVIEW_BROWSER === 'chromium';
    browser = await (chromiumMode ? chromium : webkit).launch({
      executablePath: chromiumMode
        ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        : process.env.PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH,
    });
  },
  { timeout: 30000 },
);
after(async () => {
  await browser?.close();
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
async function open(t) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
    t.diagnostic(error.stack ?? error.message);
  });
  await auditPopups(page, t);
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(server.resolvedUrls.local[0] + 'tests/fixtures/popups.html');
  await page.getByRole('button', { name: '宿主菜单', exact: true }).waitFor();
  return page;
}
const menu = (page, name) => page.getByRole('menu', { name, exact: true });
const button = (where, name) => where.getByRole('button', { name, exact: true });
const unlocked = (page) =>
  page.evaluate(() => !document.body.style.pointerEvents && !document.body.hasAttribute('data-scroll-locked'));

for (const prefix of ['宿主', '插件']) {
  test(prefix + '共享弹层首次与重复展开及时响应，多级菜单保持鼠标与键盘操作', async (t) => {
    const page = await open(t);
    const group = page.getByRole('region', { name: prefix, exact: true });
    const timings = { menu: [], sub: [], nested: [], popover: [], select: [] };
    for (let i = 0; i < 3; i++) {
      const trigger = button(group, prefix + '菜单');
      timings.menu.push(await openingTime(page, trigger, '[aria-label="' + prefix + '菜单内容"]'));
      assert.equal(await unlocked(page), true);
      const root = menu(page, prefix + '菜单内容');
      timings.sub.push(
        await openingTime(
          page,
          root.getByRole('menuitem', { name: '第一层', exact: true }),
          '[aria-label="' + prefix + '第一层"]',
          undefined,
          'hover',
        ),
      );
      timings.nested.push(
        await openingTime(
          page,
          menu(page, prefix + '第一层').getByRole('menuitem', { name: '第二层', exact: true }),
          '[aria-label="' + prefix + '第二层"]',
          undefined,
          'hover',
        ),
      );
      await menu(page, prefix + '第二层')
        .getByRole('menuitem', { name: '选择第二层', exact: true })
        .click();
      await root.waitFor({ state: 'hidden' });
      assert.equal(await page.getByLabel(prefix + '操作结果').innerText(), String(i + 1));
      await trigger.click();
      await root.getByRole('menuitem', { name: '第一层', exact: true }).hover();
      await menu(page, prefix + '第一层').waitFor();
      await root.getByRole('menuitem', { name: '另一个分组', exact: true }).hover();
      await menu(page, prefix + '另一个分组').waitFor();
      await menu(page, prefix + '第一层').waitFor({ state: 'hidden' });
      await page.keyboard.press('Escape');
      await root.waitFor({ state: 'hidden' });
      await trigger.click();
      await root.getByRole('menuitem', { name: '不可用分组', exact: true }).hover({ force: true });
      assert.equal(await menu(page, '不应打开').count(), 0);
      await page.keyboard.press('Escape');
      await root.waitFor({ state: 'hidden' });
      timings.popover.push(await openingTime(page, button(group, prefix + '弹出层'), '[aria-label="' + prefix + '弹出内容"]'));
      const surface = page.getByLabel(prefix + '弹出内容', { exact: true });
      assert.deepEqual(
        await surface.evaluate((el) => ({
          animation: getComputedStyle(el).animationName,
          backdrop: getComputedStyle(el).backdropFilter,
        })),
        { animation: 'none', backdrop: 'none' },
      );
      assert.equal(await unlocked(page), true);
      await page.getByRole('textbox', { name: '外部输入', exact: true }).click();
      await surface.waitFor({ state: 'hidden' });
      assert.equal(
        await page.getByRole('textbox', { name: '外部输入', exact: true }).evaluate((el) => el === document.activeElement),
        true,
      );
      timings.select.push(
        await openingTime(
          page,
          group.getByRole('combobox', { name: prefix + '选择框', exact: true }),
          '[data-slot=select-content]',
        ),
      );
      const options = page.locator('[data-slot=select-content]');
      assert.deepEqual(
        await options.evaluate((el) => ({
          animation: getComputedStyle(el).animationName,
          backdrop: getComputedStyle(el).backdropFilter,
        })),
        { animation: 'none', backdrop: 'none' },
      );
      await page.getByRole('option', { name: '选项 ' + (i + 1), exact: true }).click();
      await options.waitFor({ state: 'hidden' });
      assert.equal(await group.getByRole('combobox', { name: prefix + '选择框', exact: true }).innerText(), '选项 ' + (i + 1));
    }
    t.diagnostic(JSON.stringify(timings));
    for (const [kind, values] of Object.entries(timings))
      assert.ok([...values].sort((a, b) => a - b)[1] < 120, kind + ': ' + values.join(', '));
    await page.mouse.move(1, 1);
    await button(group, prefix + '菜单').press('ArrowDown');
    const first = menu(page, prefix + '菜单内容').getByRole('menuitem', { name: '第一层', exact: true });
    await first.focus();
    await page.keyboard.press('ArrowRight');
    const second = menu(page, prefix + '第一层').getByRole('menuitem', { name: '第二层', exact: true });
    await second.focus();
    await page.keyboard.press('ArrowRight');
    await menu(page, prefix + '第二层')
      .getByRole('menuitem', { name: '选择第二层', exact: true })
      .focus();
    await page.keyboard.press('ArrowLeft');
    await menu(page, prefix + '第二层').waitFor({ state: 'hidden' });
    assert.equal(await second.evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press('Escape');
    await menu(page, prefix + '菜单内容').waitFor({ state: 'hidden' });
    await page.waitForFunction((label) => document.activeElement?.textContent === label, prefix + '菜单');
    assert.equal(await button(group, prefix + '菜单').evaluate((el) => el === document.activeElement), true);
  });
}

test('非模态右键子菜单立即展开，模态编辑器内的菜单与搜索选择保留焦点和关闭层级', async (t) => {
  const page = await open(t);
  await button(page, '右键菜单目标').click({ button: 'right' });
  assert.equal(await unlocked(page), true);
  const time = await openingTime(
    page,
    menu(page, '右键操作').getByRole('menuitem', { name: '右键分组', exact: true }),
    '[aria-label=右键子菜单]',
    undefined,
    'hover',
  );
  assert.ok(time < 120, 'context submenu: ' + time);
  await menu(page, '右键子菜单').getByRole('menuitem', { name: '右键操作项', exact: true }).click();
  await menu(page, '右键操作').waitFor({ state: 'hidden' });
  await button(page, '模态编辑器').click();
  const dialog = page.getByRole('dialog', { name: '模态编辑器', exact: true });
  await button(dialog, '嵌套菜单').click();
  await menu(page, '嵌套菜单内容').getByRole('menuitem', { name: '执行', exact: true }).click();
  await menu(page, '嵌套菜单内容').waitFor({ state: 'hidden' });
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await unlocked(page), false);
  const trigger = dialog.getByRole('combobox', { name: '嵌套搜索选择', exact: true });
  await trigger.click();
  const input = page.getByRole('combobox', { name: '搜索候选', exact: true });
  await input.fill('选项 79');
  await page.keyboard.press('Enter');
  await input.waitFor({ state: 'hidden' });
  assert.equal(await trigger.innerText(), '选项 79');
  await trigger.click();
  await input.waitFor();
  await page.keyboard.press('Escape');
  await input.waitFor({ state: 'hidden' });
  assert.equal(await dialog.isVisible(), true);
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '嵌套搜索选择');
  assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
});
