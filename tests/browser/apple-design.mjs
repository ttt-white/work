import assert from 'node:assert/strict';
import { test } from 'node:test';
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
    assert.equal(parseFloat(row.duration), 0.00001);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await starter.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-native-chat-prompt-editor]').textContent.includes('目录结构'));
});
