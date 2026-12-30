import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { before, after, test } from 'node:test';
import tailwindcss from '@tailwindcss/vite';
import { build, preview } from 'vite';
import { chromium, webkit } from 'playwright';
import { contrastRatio } from '../../.agents/skills/apple-design/scripts/contrast.mjs';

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
      rolldownOptions: {
        input: ['host', 'plugin', 'mobile', 'controls'].map((name) => resolve('tests/fixtures/work-ui-' + name + '.html')),
      },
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
async function open(t, engine, mobile = false, fixture = mobile ? 'mobile' : 'host') {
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
  await page.goto(server.resolvedUrls.local[0] + 'tests/fixtures/work-ui-' + fixture + '.html');
  return page;
}
const css = (element) =>
  element.evaluate((el) => {
    const s = getComputedStyle(el);
    return { height: s.height, fontSize: s.fontSize, radius: s.borderRadius };
  });

async function renderedControlColors(page, control) {
  const points = await control.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    const swatch = el.querySelector('[data-contrast-foreground]').getBoundingClientRect();
    const background = el.querySelector('[data-contrast-background]')?.getBoundingClientRect();
    return {
      foreground: { x: swatch.x + swatch.width / 2, y: swatch.y + swatch.height / 2 },
      background: background
        ? { x: background.x + background.width / 2, y: background.y + background.height / 2 }
        : { x: bounds.x + 4, y: bounds.y + bounds.height / 2 },
    };
  });
  // Sample painted pixels so group opacity and the surface behind the control are included.
  const screenshot = await page.screenshot({ scale: 'css' });
  return page.evaluate(
    async ({ source, points }) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const pixel = ({ x, y }) => {
        const [r, g, b] = context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
        return { r, g, b };
      };
      return { foreground: pixel(points.foreground), background: pixel(points.background) };
    },
    { source: 'data:image/png;base64,' + screenshot.toString('base64'), points },
  );
}

for (const [name, engine] of Object.entries({ webkit, chromium })) {
  test(name + ' 字段说明与动态错误可被辅助技术关联，只读值可访问，放大文字不遮住反馈操作', async (t) => {
    const page = await open(t, engine, false, 'controls');
    const section = page.getByRole('region', { name: '字段与反馈状态' });
    const field = section.getByRole('textbox', { name: '服务器名称', exact: true });
    const descriptions = (control) =>
      control.evaluate((el) =>
        (el.getAttribute('aria-describedby') ?? '')
          .split(/\s+/)
          .filter(Boolean)
          .map((id) => document.getElementById(id)?.textContent),
      );
    await page.waitForFunction(() => document.getElementById('server-name')?.getAttribute('aria-invalid') === 'true');
    assert.deepEqual(await descriptions(field), [
      '用于识别当前主机。',
      '填写便于识别的名称，保存后仍可修改。',
      '名称已被使用，请换一个名称。',
    ]);
    assert.equal(await section.getByRole('alert').filter({ hasText: '名称已被使用' }).count(), 1);
    await section.getByRole('button', { name: '清除字段错误' }).click();
    await page.waitForFunction(() => !document.getElementById('server-name')?.hasAttribute('aria-invalid'));
    assert.deepEqual(await descriptions(field), ['用于识别当前主机。', '填写便于识别的名称，保存后仍可修改。']);
    assert.equal(await field.getAttribute('aria-errormessage'), null);
    for (const [label, value, description] of [
      ['只读标识', 'work://host/preview', '此值可以选择和复制。'],
      ['连接说明', '连接信息保留在当前设备。', '只读说明仍可通过键盘访问。'],
    ]) {
      const control = section.getByRole('textbox', { name: label, exact: true });
      await control.focus();
      await control.press('End');
      await control.press('x');
      assert.equal(await control.inputValue(), value);
      assert.deepEqual(await descriptions(control), [description]);
      assert.equal(await control.getAttribute('aria-invalid'), null);
    }
    await section.getByText('信任当前主机', { exact: true }).click();
    const checkbox = section.getByRole('checkbox', { name: '信任当前主机' });
    assert.equal(await checkbox.getAttribute('aria-checked'), 'true');
    assert.deepEqual(await descriptions(checkbox), ['只对已核对指纹的主机启用。']);
    const toggle = section.getByRole('switch', { name: '连接通知' });
    await toggle.focus();
    await toggle.press('Space');
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    assert.deepEqual(await descriptions(toggle), ['连接中断时显示通知。']);
    await page.setViewportSize({ width: 320, height: 900 });
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    const alert = section.getByRole('alert', { name: '' }).filter({ hasText: '主机连接已中断' });
    await alert.scrollIntoViewIfNeeded();
    const geometry = await alert.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const description = el.querySelector('[data-slot=alert-description]').getBoundingClientRect();
      const button = el.querySelector('button').getBoundingClientRect();
      return {
        width: el.clientWidth,
        scrollWidth: el.scrollWidth,
        left: box.left,
        right: box.right,
        buttonLeft: button.left,
        buttonRight: button.right,
        buttonTop: button.top,
        descriptionBottom: description.bottom,
      };
    });
    assert.ok(geometry.scrollWidth <= geometry.width + 1, JSON.stringify(geometry));
    assert.ok(geometry.buttonTop >= geometry.descriptionBottom, JSON.stringify(geometry));
    assert.ok(geometry.buttonLeft >= geometry.left && geometry.buttonRight <= geometry.right, JSON.stringify(geometry));
  });

  test(name + ' 分段、单选和滑杆保留键盘焦点，按钮和说明链接在两种外观及交互态达到合成文字对比度要求', async (t) => {
    const page = await open(t, engine, false, 'controls');
    const keyboardFocus = async (control) => {
      await page.keyboard.press('Tab');
      await control.focus();
      assert.equal(await control.evaluate((el) => el.matches(':focus-visible')), true);
      await control.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const visibleFocus = async (control) => {
      await keyboardFocus(control);
      assert.match(await control.evaluate((el) => getComputedStyle(el).boxShadow), /3px|2px/);
    };
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
      const general = page.getByRole('tab', { name: '通用', exact: true });
      await visibleFocus(general);
      await general.press('ArrowRight');
      await page.getByRole('tab', { name: '编辑器', exact: true, selected: true }).waitFor();
      assert.equal(await page.getByRole('tab', { name: '编辑器', exact: true }).getAttribute('aria-selected'), 'true');
      const system = page.getByRole('radio', { name: '跟随系统', exact: true });
      await visibleFocus(system);
      const bounds = await system.boundingBox();
      assert.ok(bounds.width >= 20 && bounds.height >= 20);
      await system.press('Space');
      await system.press('ArrowRight', { delay: 40 });
      await page.getByRole('radio', { name: '浅色', exact: true, checked: true }).waitFor();
      assert.equal(await page.getByRole('radio', { name: '浅色', exact: true }).getAttribute('aria-checked'), 'true');
      await page.getByRole('radio', { name: '浅色', exact: true }).press('ArrowRight', { delay: 40 });
      await visibleFocus(page.getByRole('radio', { name: '深色', exact: true }));
      const checkbox = await page.getByRole('checkbox', { name: '启用选项' }).boundingBox();
      assert.ok(checkbox.width >= 20 && checkbox.height >= 20);
      const slider = page.getByRole('slider', { name: '缩放' });
      await visibleFocus(slider);
      const previous = Number(await slider.getAttribute('aria-valuenow'));
      await slider.press('ArrowRight');
      assert.equal(Number(await slider.getAttribute('aria-valuenow')), previous + 1);
      for (const label of ['保存更改', '删除项目']) {
        const button = page.getByRole('button', { name: label, exact: true });
        for (const state of ['default', 'hover', 'pressed']) {
          await page.mouse.move(0, 0);
          if (state !== 'default') await button.hover();
          if (state === 'pressed') await page.mouse.down();
          try {
            if (state === 'pressed') assert.equal(await button.evaluate((el) => el.matches(':active')), true);
            await button.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
            const colors = await renderedControlColors(page, button);
            const ratio = contrastRatio(colors.foreground, colors.background);
            assert.ok(ratio >= 4.5, JSON.stringify({ theme, label, state, ratio, ...colors }));
          } finally {
            if (state === 'pressed') await page.mouse.up();
          }
        }
      }
      for (const label of ['了解字段说明', '了解空状态']) {
        const link = page.getByRole('link', { name: label, exact: true });
        for (const state of ['default', 'hover']) {
          await page.mouse.move(0, 0);
          if (state === 'hover') await link.hover();
          await link.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
          const colors = await renderedControlColors(page, link);
          const ratio = contrastRatio(colors.foreground, colors.background);
          assert.ok(ratio >= 4.5, JSON.stringify({ theme, label, state, ratio, ...colors }));
        }
      }
    }
    if (name === 'chromium') {
      await page.emulateMedia({ forcedColors: 'active' });
      const control = page.getByRole('tab', { name: '通用', exact: true });
      await keyboardFocus(control);
      const outline = await control.evaluate((el) => {
        const style = getComputedStyle(el);
        return { width: style.outlineWidth, style: style.outlineStyle };
      });
      assert.ok(parseFloat(outline.width) >= 2, JSON.stringify(outline));
      assert.equal(outline.style, 'solid');
    }
  });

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
      const secondOption = surface.getByRole('option', { name: '选项二' });
      await secondOption.dispatchEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: true, bubbles: true });
      assert.equal(await secondOption.isVisible(), true);
      await secondOption.click();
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
      fontSize: '17px',
      radius: '12px',
    });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}
