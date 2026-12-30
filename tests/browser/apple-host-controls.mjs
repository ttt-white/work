import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import tailwindcss from '@tailwindcss/vite';
import { build, preview } from 'vite';
import { chromium, webkit } from 'playwright';

let directory, server;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'work-apple-host-controls-'));
  await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [tailwindcss()],
    resolve: { alias: { '@': resolve('src') }, dedupe: ['react', 'react-dom'] },
    build: { outDir: directory, rolldownOptions: { input: resolve('tests/fixtures/apple-host-controls.html') } },
  });
  server = await preview({
    configFile: false,
    logLevel: 'silent',
    build: { outDir: directory },
    preview: { host: '127.0.0.1', port: 0 },
  });
});
after(async () => {
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
async function open(t, engine, options = {}) {
  const browser = await engine.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 950 }, reducedMotion: 'reduce', ...options });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(server.resolvedUrls.local[0] + 'tests/fixtures/apple-host-controls.html');
  return page;
}
async function composeEscape(page, locator) {
  await locator.evaluate((el) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 229,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
}
for (const [name, engine] of Object.entries({ webkit, chromium })) {
  test(name + ' 宿主菜单具有默认外观、层级键盘导航及输入法与焦点恢复', async (t) => {
    const page = await open(t, engine);
    await page.getByRole('button', { name: '默认右键菜单', exact: true }).click({ button: 'right' });
    const menu = page.getByRole('menu', { name: '默认操作', exact: true });
    await menu.waitFor();
    const style = await menu.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        background: s.backgroundColor,
        border: parseFloat(s.borderTopWidth),
        radius: parseFloat(s.borderRadius),
        minWidth: parseFloat(s.minWidth),
      };
    });
    assert.notEqual(style.background, 'rgba(0, 0, 0, 0)');
    assert.ok(style.border >= 1);
    assert.ok(style.radius >= 6);
    assert.ok(style.minWidth >= 176);
    await menu.getByRole('menuitem', { name: '打开项目', exact: true }).focus();
    await composeEscape(page, menu);
    assert.ok(await menu.isVisible());
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.activeElement?.textContent === '更多操作');
    assert.equal(
      await menu.getByRole('menuitem', { name: '更多操作', exact: true }).evaluate((el) => el === document.activeElement),
      true,
    );
    await page.keyboard.press('ArrowRight');
    await page.getByRole('menu', { name: '更多操作', exact: true }).waitFor();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    const trigger = page.getByRole('button', { name: '自定义文件菜单', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const custom = page.getByRole('menu', { name: '文件操作', exact: true });
    await custom.waitFor();
    await composeEscape(page, custom);
    assert.ok(await custom.isVisible());
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowRight');
    const sub = page.getByRole('menu', { name: '更多文件操作', exact: true });
    await sub.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === '复制名称');
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.activeElement?.textContent === '显示位置');
    assert.equal(
      await sub.getByRole('menuitem', { name: '显示位置', exact: true }).evaluate((el) => el === document.activeElement),
      true,
    );
    await page.keyboard.press('Escape');
    await sub.waitFor({ state: 'hidden' });
    assert.ok(await custom.isVisible());
    await page.keyboard.press('Escape');
    await custom.waitFor({ state: 'hidden' });
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
    await trigger.focus();
    await page.keyboard.press('Enter');
    await custom.waitFor();
    await page.keyboard.press('Tab');
    await custom.waitFor({ state: 'hidden' });
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
  });
  test(name + ' 字段、搜索、分段与进度状态保持语义及放大文字布局', async (t) => {
    const page = await open(t, engine);
    const number = page.getByRole('spinbutton', { name: '数值设置', exact: true });
    await number.fill('0');
    await page.keyboard.press('ArrowUp');
    assert.equal(await number.inputValue(), '1');
    await page.keyboard.press('Enter');
    assert.equal(await page.getByLabel('已保存数值').innerText(), '1');
    await number.fill('5');
    assert.equal(await number.getAttribute('aria-valuenow'), '5');
    await page.keyboard.press('Escape');
    assert.equal(await number.inputValue(), '1');
    assert.equal(await number.getAttribute('aria-valuenow'), '1');
    await number.fill('10');
    await page.keyboard.press('Tab');
    await number.fill('100');
    await page.keyboard.press('Tab');
    assert.equal(await number.inputValue(), '10');
    assert.equal(await number.getAttribute('aria-valuenow'), '10');
    assert.equal(await page.getByRole('progressbar', { name: '超出进度' }).getAttribute('aria-valuenow'), '100');
    assert.equal(await page.getByRole('progressbar', { name: '未知进度' }).getAttribute('aria-valuenow'), '0');
    await page.getByRole('button', { name: '项目颜色', exact: true }).click();
    const color = page.getByRole('textbox', { name: '十六进制', exact: true });
    await color.fill('wrong');
    assert.equal(await color.getAttribute('aria-invalid'), 'true');
    const error = await color.getAttribute('aria-describedby');
    assert.ok(error);
    assert.match(await page.locator('[id=' + JSON.stringify(error) + ']').innerText(), /6 位/);
    await page.keyboard.press('Escape');
    const picker = page.getByRole('combobox', { name: '选择项目', exact: true });
    await picker.click();
    assert.equal(await picker.getAttribute('aria-haspopup'), 'dialog');
    const popup = await picker.getAttribute('aria-controls');
    assert.ok(popup);
    assert.equal(await page.locator('[id=' + JSON.stringify(popup) + ']').getAttribute('role'), 'dialog');
    await page.getByRole('combobox', { name: '搜索项目', exact: true }).fill('项目二');
    await page.getByRole('option', { name: '项目二', exact: true }).click();
    assert.match(await picker.innerText(), /项目二/);
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '选择项目');
    await page.getByRole('tab', { name: '高级', exact: true }).focus();
    await page.keyboard.press('Space');
    const panel = page.getByRole('tabpanel');
    await panel.focus();
    assert.equal(await panel.evaluate((el) => el.matches(':focus-visible')), true);
    assert.notEqual(await panel.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
    await page.evaluate(() => {
      document.documentElement.style.setProperty('font-size', '32px', 'important');
      document.documentElement.style.setProperty('--chat-ui-font-size', '28px');
    });
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.documentElement).fontSize) >= 32);
    const command = page.locator('[data-slot=command-item]').first();
    await page.waitForFunction(
      () => parseFloat(getComputedStyle(document.querySelector('[data-slot=command-item]')).fontSize) >= 26,
    );
    const geometry = await command.evaluate((el) => ({
      height: el.clientHeight,
      scroll: el.scrollHeight,
      font: parseFloat(getComputedStyle(el).fontSize),
      root: getComputedStyle(document.documentElement).fontSize,
      token: getComputedStyle(el).getPropertyValue('--form-font-size'),
      shared: getComputedStyle(el).getPropertyValue('--work-ui-form-font-size'),
    }));
    t.diagnostic(JSON.stringify(geometry));
    assert.ok(geometry.font >= 26);
    assert.ok(geometry.height >= geometry.scroll);
  });
  test(name + ' 自定义模态与警告在小视窗保留可达操作及输入法关闭保护', async (t) => {
    const page = await open(t, engine, { viewport: { width: 390, height: 480 }, hasTouch: true });
    await page.getByRole('button', { name: '默认右键菜单', exact: true }).click({ button: 'right' });
    const row = page.getByRole('menuitem', { name: '打开项目', exact: true });
    await row.waitFor();
    assert.ok((await row.boundingBox()).height >= 44);
    await page.keyboard.press('Escape');
    await row.waitFor({ state: 'hidden' });
    for (const [trigger, title, close] of [
      ['自定义长对话框', '长对话框', '关闭对话框'],
      ['自定义长警告', '长警告', '取消操作'],
    ]) {
      await page.getByRole('button', { name: trigger, exact: true }).click();
      const dialog = page.getByRole(title === '长警告' ? 'alertdialog' : 'dialog', { name: title, exact: true });
      await dialog.waitFor();
      const bounds = await dialog.boundingBox();
      assert.ok(bounds.x >= 15 && bounds.y >= 15);
      assert.ok(bounds.x + bounds.width <= 375);
      assert.ok(bounds.y + bounds.height <= 465);
      await composeEscape(page, dialog);
      assert.ok(await dialog.isVisible());
      await dialog.getByRole('button', { name: close, exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    }
  });
}
