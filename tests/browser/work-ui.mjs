import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { before, after, test } from 'node:test';
import tailwindcss from '@tailwindcss/vite';
import { build, preview } from 'vite';
import { chromium, webkit } from 'playwright';

let directory, server;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'work-ui-'));
  await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [tailwindcss()],
    resolve: { alias: { '@': resolve('src') }, dedupe: ['react', 'react-dom'] },
    build: {
      outDir: directory,
      rolldownOptions: { input: ['host', 'plugin', 'mobile'].map((name) => resolve('tests/fixtures/work-ui-' + name + '.html')) },
    },
  });
  server = await preview({
    configFile: false,
    logLevel: 'silent',
    build: { outDir: directory },
    preview: { host: '127.0.0.1', port: 0 },
  });
  await mkdir('docs/ui-audit', { recursive: true });
});
after(async () => {
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
async function open(t, engine, mobile = false) {
  const browser = await engine.launch();
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1320, height: 920 },
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(server.resolvedUrls.local[0] + 'tests/fixtures/work-ui-' + (mobile ? 'mobile' : 'host') + '.html');
  return page;
}
const css = (element) =>
  element.evaluate((el) => {
    const s = getComputedStyle(el);
    return { height: s.height, fontSize: s.fontSize, radius: s.borderRadius };
  });

for (const [name, engine] of Object.entries({ webkit, chromium })) {
  test(name + ' 宿主与独立 iframe 的密度、圆角、阴影、焦点和中文输入一致', async (t) => {
    const page = await open(t, engine);
    const frame = page.frameLocator('iframe');
    await frame.getByRole('heading', { name: '插件 iframe' }).waitFor();
    for (const theme of ['light', 'dark']) {
      const tokens = await page.evaluate((theme) => {
        document.documentElement.classList.toggle('dark', theme === 'dark');
        const s = getComputedStyle(document.documentElement);
        return Object.fromEntries(
          [
            'background',
            'foreground',
            'card',
            'card-foreground',
            'popover',
            'popover-foreground',
            'primary',
            'primary-foreground',
            'secondary',
            'secondary-foreground',
            'muted',
            'muted-foreground',
            'accent',
            'accent-foreground',
            'border',
            'input',
            'ring',
            'destructive',
            'radius',
          ].map((key) => ['--work-' + key, s.getPropertyValue('--' + key)]),
        );
      }, theme);
      await frame.locator('html').evaluate(
        (el, { theme, tokens }) => {
          el.classList.toggle('dark', theme === 'dark');
          el.style.colorScheme = theme;
          for (const [key, value] of Object.entries(tokens)) el.style.setProperty(key, value);
        },
        { theme, tokens },
      );
      for (const [selector, height, fontSize] of [
        ['[data-testid=default-button]', '32px', '13px'],
        ['[data-testid=toolbar-button]', '28px', '12px'],
        ['input[aria-label=名称]', '32px', '13px'],
        ['input[aria-label=紧凑输入]', '28px', '12px'],
        ['[data-slot=select-trigger]', '32px', '13px'],
      ]) {
        const expected = await css(page.locator(selector));
        assert.equal(expected.height, height, selector);
        assert.equal(expected.fontSize, fontSize, selector);
        assert.deepEqual(await css(frame.locator(selector)), expected, selector);
      }
      for (const surface of [page, frame]) {
        const opener = surface.getByRole('button', { name: '打开浮层', exact: true });
        await opener.click();
        const popup = surface.getByRole('dialog', { name: '编辑浮层' });
        await popup.waitFor();
        await popup.getByRole('textbox').dispatchEvent('keydown', {
          key: 'Escape',
          keyCode: 229,
          isComposing: true,
          bubbles: true,
        });
        assert.equal(await popup.isVisible(), true);
        const treatment = await popup.evaluate((el) => {
          const s = getComputedStyle(el);
          return { shadow: s.boxShadow, radius: s.borderRadius, animation: s.animationName, blur: s.backdropFilter };
        });
        assert.equal(treatment.animation, 'none');
        assert.equal(treatment.blur, 'none');
        if (surface === page) tokens.treatment = treatment;
        else assert.deepEqual(treatment, tokens.treatment);
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
      }
      if (name === 'webkit') await page.screenshot({ path: 'docs/ui-audit/components-' + theme + '.png', fullPage: true });
    }
    for (const surface of [page, frame]) {
      const sheetTrigger = surface.getByRole('button', { name: '打开抽屉', exact: true });
      await sheetTrigger.click();
      const sheet = surface.getByRole('dialog', { name: '编辑抽屉' });
      const sheetInput = sheet.getByRole('textbox');
      await sheetInput.fill('抽屉中文草稿');
      await sheetInput.dispatchEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: true, bubbles: true });
      assert.equal(await sheet.isVisible(), true);
      assert.equal(await sheetInput.inputValue(), '抽屉中文草稿');
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      assert.equal(await sheetTrigger.evaluate((el) => el === document.activeElement), true);
      const input = surface.getByRole('textbox', { name: '名称', exact: true });
      await input.click();
      await input.dispatchEvent('compositionstart', { data: '中' });
      await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true });
      assert.equal(await surface.getByLabel('键盘事件').innerText(), '0');
      await input.dispatchEvent('compositionend', { data: '中文' });
      await input.press('Enter');
      assert.equal(await surface.getByLabel('键盘事件').innerText(), '1');
      assert.equal(await input.inputValue(), '未保存的中文草稿');
      await page.keyboard.press('Tab');
      await input.focus();
      assert.equal(await input.evaluate((el) => el.matches(':focus-visible')), true);
      await input.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.match(await input.evaluate((el) => getComputedStyle(el).boxShadow), /3px/);
      await surface.getByRole('button', { name: '打开对话框', exact: true }).click();
      const dialog = surface.getByRole('dialog', { name: '编辑项目' });
      await dialog.waitFor();
      const field = dialog.getByRole('textbox');
      await field.dispatchEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: true, bubbles: true });
      assert.equal(await dialog.isVisible(), true);
      await dialog.getByRole('combobox').click();
      await surface.getByRole('option', { name: '选项二' }).click();
      assert.equal(await dialog.getByRole('combobox').innerText(), '选项二');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    }
  });

  test(name + ' 移动确认默认保留草稿，支持键盘、焦点返回与上下文失效', async (t) => {
    const page = await open(t, engine, true);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('文件操作').click();
    const parent = page.getByRole('dialog', { name: '文件操作' });
    await button('关闭文件').click();
    const confirm = page.getByRole('alertdialog', { name: '关闭文件' });
    await confirm.waitFor();
    assert.equal(
      await confirm.getByRole('button', { name: '取消', exact: true }).evaluate((el) => el === document.activeElement),
      true,
    );
    for (const action of ['取消', '放弃修改'])
      assert.ok((await confirm.getByRole('button', { name: action, exact: true }).boundingBox()).height >= 48);
    if (name === 'webkit') await page.screenshot({ path: 'docs/ui-audit/mobile-confirm.png' });
    await page.keyboard.press('Escape');
    await confirm.waitFor({ state: 'hidden' });
    assert.equal(await parent.isVisible(), true);
    assert.equal(await button('关闭文件').evaluate((el) => el === document.activeElement), true);
    await page
      .getByRole('status')
      .filter({ hasText: /^已保留$/ })
      .waitFor();
    assert.equal(await page.getByRole('status').innerText(), '已保留');
    await button('关闭文件').click();
    await confirm.getByRole('button', { name: '放弃修改', exact: true }).click();
    await page
      .getByRole('status')
      .filter({ hasText: /^已放弃$/ })
      .waitFor();
    assert.equal(await page.getByRole('status').innerText(), '已放弃');
    await button('关闭文件').click();
    await confirm.waitFor();
    await button('切换上下文').evaluate((el) => el.click());
    await confirm.waitFor({ state: 'hidden' });
    await page
      .getByRole('status')
      .filter({ hasText: /^已保留$/ })
      .waitFor();
    assert.equal(await page.getByRole('status').innerText(), '已保留');
    await parent.getByRole('button', { name: '关闭', exact: true }).click();
    assert.deepEqual(await css(page.getByRole('textbox', { name: '手机输入' })), {
      height: '48px',
      fontSize: '16px',
      radius: '12px',
    });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}
