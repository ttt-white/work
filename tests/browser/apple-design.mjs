import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { contrastRatio } from '../../.agents/skills/apple-design/scripts/contrast.mjs';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

async function open(t, { theme = 'light', width = 1280, height = 800 } = {}) {
  const { page, url } = await previewPage(t);
  await page.setViewportSize({ width, height });
  await page.addInitScript(desktop, { theme, agent: 'codex', leftSidebarView: 'workspaces' });
  await page.addInitScript(() => {
    const prefs = JSON.parse(localStorage.getItem('work-shell-preferences'));
    localStorage.setItem('work-shell-preferences', JSON.stringify({ ...prefs, sidebarOpen: false, rightSidebarOpen: false }));
  });
  await page.goto(url);
  await page.locator('[data-chat-starter]').first().waitFor();
  return page;
}

test('任务起点支持键盘操作，只填写当前草稿，不发送或覆盖已有文字', async (t) => {
  const page = await open(t);
  const starter = page.getByRole('button', { name: '了解这个项目', exact: true });
  const editor = page.locator('[data-native-chat-prompt-editor]').first();
  await starter.focus();
  assert.equal(await starter.evaluate((el) => el.matches(':focus-visible')), true);
  await starter.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-native-chat-prompt-editor]').textContent.includes('目录结构'));
  assert.equal(await editor.evaluate((el) => el.contains(document.activeElement)), true);
  assert.equal(await page.evaluate(() => window.requests.length), 0);
  await editor.fill('保留我的修改计划');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-chat-starter]')].every((el) => el.disabled));
  assert.equal(await editor.innerText(), '保留我的修改计划');
  await editor.fill('');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-chat-starter]')].every((el) => !el.disabled));
  await page.getByRole('button', { name: '检查代码问题', exact: true }).click();
  await page.waitForFunction(() =>
    document.querySelector('[data-native-chat-prompt-editor]').textContent.includes('先不要修改文件'),
  );
  assert.equal(await page.evaluate(() => window.requests.length), 0);
});

for (const theme of ['light', 'dark']) {
  test(theme + ' 设置搜索只有一圈焦点，查询、键盘清空和窄窗放大文字正常', async (t) => {
    const page = await open(t, { theme });
    await page.locator('[data-app-rail-item=account]').click();
    const input = page.getByRole('textbox', { name: '搜索设置', exact: true });
    const field = page.locator('[data-settings-page] aside .work-search').first();
    await input.waitFor();
    await input.focus();
    const assertSingleFocus = async (control, wrapper) => {
      assert.equal(await control.evaluate((el) => el === document.activeElement), true);
      await page.waitForFunction(() => getComputedStyle(document.activeElement).boxShadow === 'none');
      assert.equal(await control.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
      assert.equal(await control.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
      assert.match(await wrapper.evaluate((el) => getComputedStyle(el).boxShadow), /inset/);
      assert.ok((await wrapper.evaluate((el) => parseFloat(getComputedStyle(el).borderRadius))) >= 4);
    };
    await assertSingleFocus(input, field);
    if (process.env.WORK_APPLE_SHOTS) {
      await mkdir(process.env.WORK_APPLE_SHOTS, { recursive: true });
      await page
        .locator('[data-settings-page] aside > div')
        .first()
        .screenshot({
          path: process.env.WORK_APPLE_SHOTS + '/settings-search-' + theme + '.png',
          animations: 'disabled',
        });
    }
    await input.fill('外观');
    await page.locator('[data-settings-nav=appearance]').waitFor();
    await page.locator('[data-settings-nav=general]').waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-settings-nav=general]').count(), 0);
    const clear = field.getByRole('button', { name: '清除搜索', exact: true });
    await page.keyboard.press(process.env.WORK_PREVIEW_BROWSER === 'chromium' ? 'Tab' : 'Alt+Tab');
    assert.equal(await clear.evaluate((el) => el === document.activeElement), true);
    assert.equal(await field.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
    assert.notEqual(await clear.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
    await clear.press('Enter');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '搜索设置');
    assert.equal(await input.inputValue(), '');
    await page.locator('[data-settings-nav=general]').waitFor();
    await assertSingleFocus(input, field);
    await page.locator('[data-settings-nav=general]').focus();
    await page.keyboard.press((await page.evaluate(() => navigator.platform.includes('Mac'))) ? 'Meta+f' : 'Control+f');
    await assertSingleFocus(input, field);
    await page.setViewportSize({ width: 560, height: 800 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await input.fill('一段很长的设置查询文字');
    await assertSingleFocus(input, field);
    await page.getByRole('status').filter({ hasText: '无匹配设置' }).waitFor();
    const heading = await page.getByRole('heading', { name: '通用', level: 1 }).boundingBox();
    const focusedField = await field.boundingBox();
    assert.ok(focusedField.y + focusedField.height <= heading.y, '设置搜索展开后不遮挡内容标题');
    const description = page.getByText('退出 Work；存在执行中的任务时，会再次确认。', { exact: true });
    assert.equal(
      await description.evaluate((el) => {
        const style = getComputedStyle(el);
        return Number.parseFloat(style.lineHeight) >= Number.parseFloat(style.fontSize) * 1.4;
      }),
      true,
    );
    const backLabel = page.getByRole('button', { name: '返回应用', exact: true }).locator('span');
    assert.equal(
      await backLabel.evaluate(
        (el) =>
          el.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(el).lineHeight) + 1 &&
          el.scrollWidth <= el.clientWidth,
      ),
      true,
    );
    const bounds = await field.evaluate((el) => {
      const field = el.getBoundingClientRect();
      const input = el.querySelector('input').getBoundingClientRect();
      const button = el.querySelector('button').getBoundingClientRect();
      return { left: field.left, right: field.right, inputWidth: input.width, inputRight: input.right, buttonLeft: button.left };
    });
    assert.ok(bounds.left >= 0 && bounds.right <= 560 && bounds.inputWidth > 0 && bounds.inputRight < bounds.buttonLeft);
    const sidebar = page.locator('[data-settings-page] aside');
    const sidebarWidth = await sidebar.evaluate((el) => el.getBoundingClientRect().width);
    await page.keyboard.press(process.env.WORK_PREVIEW_BROWSER === 'chromium' ? 'Tab' : 'Alt+Tab');
    assert.equal(await clear.evaluate((el) => el === document.activeElement), true);
    assert.equal(await field.evaluate((el) => el.getBoundingClientRect().width), bounds.right - bounds.left);
    await sidebar.getByRole('button', { name: '返回应用', exact: true }).focus();
    assert.ok((await field.evaluate((el) => el.getBoundingClientRect().width)) < bounds.right - bounds.left);
    assert.equal(await sidebar.evaluate((el) => el.getBoundingClientRect().width), sidebarWidth);
    await input.focus();
    if (process.env.WORK_APPLE_SHOTS) {
      await page.screenshot({
        path: process.env.WORK_APPLE_SHOTS + '/settings-search-large-text-' + theme + '.png',
        animations: 'disabled',
      });
    }
    await clear.click();
    assert.equal(await input.inputValue(), '');
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await input.fill('外观');
    await input.press('Escape');
    assert.equal(await input.inputValue(), '');
    await input.fill('外观');
    await input.press('ArrowDown');
    await page.locator('[data-settings-nav=appearance]:focus').waitFor();
    await input.press('Enter');
    await page.getByRole('heading', { name: '外观', level: 1 }).waitFor();
    await clear.click();
    await page.locator('[data-settings-nav=shortcuts]').click();
    const shortcut = page.getByRole('textbox', { name: '搜索快捷键', exact: true });
    await shortcut.focus();
    await assertSingleFocus(shortcut, page.locator('.work-search').filter({ has: shortcut }));
    const count = await page.locator('[data-shortcut-action]').count();
    await shortcut.fill('查找');
    await page.waitForFunction((before) => {
      const current = document.querySelectorAll('[data-shortcut-action]').length;
      return current > 0 && current < before;
    }, count);
    const matches = await page.locator('[data-shortcut-action]').count();
    assert.ok(matches > 0 && matches < count);
    await page.getByRole('button', { name: '清除快捷键搜索', exact: true }).click();
    await page.waitForFunction((before) => document.querySelectorAll('[data-shortcut-action]').length === before, count);
    assert.equal(await shortcut.inputValue(), '');
    assert.equal(await page.locator('[data-shortcut-action]').count(), count);
  });
  test(theme + ' 模型选择器搜索焦点与刷新按钮独立，内缩圆角不被弹层裁切', async (t) => {
    const page = await open(t, { theme });
    await page.locator('[data-native-chat-model-picker]:visible').click();
    const picker = page.locator('[data-agent-launch-picker]');
    const input = picker.getByRole('combobox', { name: '搜索模型', exact: true });
    await input.waitFor();
    assert.equal(await input.evaluate((el) => el === document.activeElement), true);
    const field = picker.locator('[data-slot=command-search-field]');
    const wrapper = picker.locator('[data-cmdk-input-wrapper]');
    assert.notEqual(await field.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
    assert.equal(await wrapper.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
    const header = await wrapper.boundingBox();
    const bounds = await field.boundingBox();
    assert.ok(bounds.x > header.x && bounds.y > header.y);
    assert.ok(bounds.x + bounds.width < header.x + header.width);
    if (process.env.WORK_APPLE_SHOTS) {
      await mkdir(process.env.WORK_APPLE_SHOTS, { recursive: true });
      await page.locator('[data-slot=popover-content]:has([data-agent-launch-picker])').screenshot({
        path: process.env.WORK_APPLE_SHOTS + '/model-search-' + theme + '.png',
        animations: 'disabled',
      });
    }
    const refresh = picker.getByRole('button', { name: '刷新本机模型', exact: true });
    // Safari's default Tab navigation includes buttons when Option is held.
    await page.keyboard.press(process.env.WORK_PREVIEW_BROWSER === 'chromium' ? 'Tab' : 'Alt+Tab');
    assert.equal(await refresh.evaluate((el) => el === document.activeElement), true);
    assert.equal(await field.evaluate((el) => el.matches(':focus-within')), false);
    await input.fill('cod');
    await picker.getByRole('button', { name: '清空搜索', exact: true }).click();
    assert.equal(await input.inputValue(), '');
    assert.equal(await input.evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
  });
  test(theme + ' 会话与主按钮达到 4.5:1，设置导航标注当前位置', async (t) => {
    const page = await open(t, { theme });
    const ratios = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const pixel = () => {
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return { r, g, b };
      };
      const sample = (element) => {
        const layers = [];
        for (let node = element; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 1, 1);
        for (const color of layers) {
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
        }
        const background = pixel();
        ctx.fillStyle = getComputedStyle(element).color;
        ctx.fillRect(0, 0, 1, 1);
        return { foreground: pixel(), background };
      };
      const start = document.querySelector('.native-chat-start');
      const pairs = [...start.querySelectorAll('h2, p, .native-chat-start-context, [data-chat-starter]')].map(sample);
      // Resolve semantic action colors through the actual production CSS.
      for (const [background, foreground] of [
        ['--primary', '--primary-foreground'],
        ['--destructive-fill', '--destructive-foreground'],
        ['--accent', '--theme-accent'],
        ['--accent', '--destructive'],
        ['--accent', '--status-success'],
      ]) {
        const action = document.createElement('button');
        action.style.background = 'var(' + background + ')';
        action.style.color = 'var(' + foreground + ')';
        document.body.append(action);
        pairs.push(sample(action));
        action.remove();
      }
      return pairs;
    });
    for (const { foreground, background } of ratios) {
      const ratio = contrastRatio(foreground, background);
      assert.ok(ratio >= 4.5, JSON.stringify({ foreground, background, ratio }));
    }
    t.diagnostic(
      '实测最低文字对比度 ' +
        Math.min(...ratios.map(({ foreground, background }) => contrastRatio(foreground, background))).toFixed(2) +
        ':1',
    );
    await page.locator('[data-app-rail-item=account]').click();
    const selected = page.locator('[data-settings-nav][aria-current=page]');
    await selected.waitFor();
    assert.equal(await selected.count(), 1);
    assert.equal(await page.locator('[data-settings-card]').first().isVisible(), true);
  });
}

test('窄窗、放大文字和减少动态效果时，任务起点仍能访问且没有横向溢出', async (t) => {
  const page = await open(t, { width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  const starter = page.getByRole('button', { name: '了解这个项目', exact: true });
  await starter.scrollIntoViewIfNeeded();
  const bounds = await page.locator('[data-chat-starter]').evaluateAll((rows) =>
    rows.map((row) => {
      const rect = row.getBoundingClientRect();
      return {
        x: rect.x,
        right: rect.right,
        width: rect.width,
        height: rect.height,
        duration: getComputedStyle(row).transitionDuration,
      };
    }),
  );
  for (const row of bounds) {
    assert.ok(row.x >= 0 && row.right <= 390 && row.width >= 44 && row.height >= 44, JSON.stringify(row));
    assert.equal(parseFloat(row.duration), 0);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await starter.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-native-chat-prompt-editor]').textContent.includes('目录结构'));
});
