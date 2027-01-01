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
  test(name + ' 组合搜索只显示容器焦点，内嵌输入与独立操作不重复高亮，普通输入保留焦点', async (t) => {
    const page = await open(t, engine, { viewport: { width: 360, height: 800 } });
    for (const dark of [false, true]) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), dark);
      for (const surface of ['embedded', 'plain', 'nested', 'textarea-plain', 'textarea-composite']) {
        const field = page.locator('[data-field-search-example=' + surface + ']');
        const input = field.getByRole('textbox');
        const action = field.getByRole('button');
        await input.focus();
        await page.waitForFunction((surface) => {
          const input = document.querySelector('[data-field-search-example=' + surface + '] :is(input, textarea)');
          return getComputedStyle(input).boxShadow === 'none';
        }, surface);
        const focused = await field.evaluate((el) => {
          const outer = getComputedStyle(el);
          const inner = getComputedStyle(el.querySelector('input, textarea'));
          return {
            outerShadow: outer.boxShadow,
            outerRadius: parseFloat(outer.borderRadius),
            innerShadow: inner.boxShadow,
            innerOutline: inner.outlineStyle,
          };
        });
        assert.match(focused.outerShadow, /inset/);
        assert.ok(focused.outerRadius >= 4);
        assert.equal(focused.innerShadow, 'none');
        assert.equal(focused.innerOutline, 'none');
        await page.keyboard.press(name === 'webkit' ? 'Alt+Tab' : 'Tab');
        assert.equal(await action.evaluate((el) => el === document.activeElement), true);
        await page.waitForFunction((surface) => {
          const field = document.querySelector('[data-field-search-example=' + surface + ']');
          return getComputedStyle(field).boxShadow === 'none';
        }, surface);
        assert.equal(await field.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
        assert.notEqual(await action.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
      }
      const standalone = page.getByRole('textbox', { name: '独立输入框', exact: true });
      const blurred = await standalone.evaluate((el) => getComputedStyle(el).boxShadow);
      await standalone.focus();
      await page.waitForFunction((blurred) => {
        const input = document.querySelector('input[aria-label="独立输入框"]');
        return getComputedStyle(input).boxShadow !== blurred;
      }, blurred);
      assert.equal(await standalone.evaluate((el) => el.matches(':focus-visible')), true);
      assert.notEqual(await standalone.evaluate((el) => getComputedStyle(el).boxShadow), blurred);
      assert.notEqual(await standalone.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
      await standalone.fill('独立输入仍可编辑');
      assert.equal(await standalone.inputValue(), '独立输入仍可编辑');
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    for (const field of await page.locator('[data-field-search-example]').all()) {
      await field.getByRole('textbox').fill('一段很长的组合搜索文字');
      const bounds = await field.evaluate((el) => {
        const field = el.getBoundingClientRect();
        const input = el.querySelector('input, textarea').getBoundingClientRect();
        const action = el.querySelector('button').getBoundingClientRect();
        return {
          left: field.left,
          right: field.right,
          inputWidth: input.width,
          inputRight: input.right,
          actionLeft: action.left,
        };
      });
      assert.ok(bounds.left >= 0 && bounds.right <= 360 && bounds.inputWidth > 0 && bounds.inputRight < bounds.actionLeft);
    }
  });
  test(name + ' 搜索栏焦点贴合字段且与右侧操作独立，窄窗放大文字保留圆角和命中范围', async (t) => {
    const page = await open(t, engine, { viewport: { width: 360, height: 800 } });
    for (const dark of [false, true]) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), dark);
      for (const variant of ['default', 'switcher', 'pill', 'picker']) {
        const example = page.locator('[data-search-example=' + variant + ']');
        const input = example.getByRole('combobox', { name: variant + ' 搜索', exact: true });
        const field = example.locator('[data-slot=command-search-field]');
        const wrapper = example.locator('[data-cmdk-input-wrapper]');
        const refresh = example.getByRole('button', { name: variant + ' 刷新', exact: true });
        await input.focus();
        const focused = await field.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const wrapper = el.parentElement;
          const outer = wrapper.getBoundingClientRect();
          return {
            shadow: getComputedStyle(el).boxShadow,
            wrapperShadow: getComputedStyle(wrapper).boxShadow,
            radius: parseFloat(getComputedStyle(el).borderRadius),
            insetX: rect.x - outer.x,
            insetY: rect.y - outer.y,
          };
        });
        assert.notEqual(focused.shadow, 'none');
        assert.equal(focused.wrapperShadow, 'none');
        assert.ok(focused.radius >= 4, JSON.stringify(focused));
        if (variant === 'pill') {
          assert.equal(focused.insetX, 0, '圆角搜索字段与其可见背景应从同一边界开始');
          assert.equal(focused.insetY, 0, '圆角搜索字段不应在背景内再次缩进');
          assert.equal(await wrapper.evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
        } else {
          assert.ok(focused.insetX >= 4 && focused.insetY >= 2, JSON.stringify(focused));
        }
        assert.equal(await refresh.evaluate((el) => !!el.closest('[data-slot=command-search-field]')), false);
        // Safari uses Option-Tab to include buttons with its default keyboard navigation setting.
        await page.keyboard.press(name === 'webkit' ? 'Alt+Tab' : 'Tab');
        assert.equal(await refresh.evaluate((el) => el === document.activeElement), true);
        assert.equal(await field.evaluate((el) => el.matches(':focus-within')), false);
        // WebKit can apply the :focus-within style change after keyboard focus has already moved.
        await page.waitForFunction((variant) => {
          const field = document.querySelector('[data-search-example=' + variant + '] [data-slot=command-search-field]');
          return !field.matches(':focus-within') && getComputedStyle(field).boxShadow === 'none';
        }, variant);
        assert.equal(await field.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
        assert.equal(await wrapper.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
        if (variant === 'pill') {
          await field.locator('svg').click();
          assert.equal(await input.evaluate((el) => el === document.activeElement), true);
          await refresh.focus();
          await field.click({ position: { x: 2, y: 2 } });
          assert.equal(await input.evaluate((el) => el === document.activeElement), true);
        }
      }
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
      document.documentElement.style.setProperty('--chat-ui-font-size', '28px');
    });
    const example = page.locator('[data-search-example=switcher]');
    await example.getByRole('combobox').fill('一个用于测试的很长的搜索文本');
    const bounds = await example.locator('[data-cmdk-input-wrapper]').evaluate((el) => {
      const input = el.querySelector('input').getBoundingClientRect();
      const action = el.querySelector('button').getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { x: r.x, right: r.right, inputRight: input.right, actionX: action.x, actionRight: action.right };
    });
    assert.ok(bounds.x >= 0 && bounds.right <= 360 && bounds.inputRight < bounds.actionX && bounds.actionRight <= bounds.right);
  });
  test(name + ' 默认右键菜单具有标准外观、层级键盘导航及输入法关闭保护', async (t) => {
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
  });
  test(name + ' 自定义菜单支持层级键盘导航、输入法保护及关闭后回焦', async (t) => {
    const page = await open(t, engine);
    const trigger = page.getByRole('button', { name: '自定义文件菜单', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const custom = page.getByRole('menu', { name: '文件操作', exact: true });
    await custom.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === '打开文件');
    await composeEscape(page, custom);
    assert.ok(await custom.isVisible());
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.activeElement?.textContent === '更多文件操作');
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
    await page.waitForFunction(() => document.activeElement?.textContent === '自定义文件菜单');
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
    await trigger.focus();
    await page.keyboard.press('Enter');
    await custom.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === '打开文件');
    await page.keyboard.press('Tab');
    await custom.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.textContent === '自定义文件菜单');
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
