import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

for (const theme of ['light', 'dark']) {
  test('tool failures stay highlighted in the summary and expanded rows (' + theme + ')', async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript(desktop, { theme, agent: 'codex' });
    await page.addInitScript(() => {
      const run = {
        title: '命令',
        lines: [
          { kind: 'run', label: 'bash', command: 'pnpm test', isError: true, output: 'exit code 1' },
          ...Array.from({ length: 11 }, (_, i) => ({ kind: 'run', label: 'bash', command: 'echo ' + i })),
          ...['main.ts', 'index.ts'].map((detail) => ({ kind: 'read', label: 'read', detail })),
        ],
      };
      const messages = [
        {
          id: 'a',
          role: 'assistant',
          agent: 'codex',
          timestamp: Date.now(),
          markdown: '检查完成',
          workedSeconds: 62,
          stopped: true,
          blocks: [
            { kind: 'tool-run', run },
            { kind: 'text', text: '检查完成' },
          ],
        },
        {
          id: 'b',
          role: 'assistant',
          agent: 'codex',
          timestamp: Date.now(),
          markdown: '停止',
          toolRun: { title: '命令', lines: [{ kind: 'run', label: 'bash', command: 'sleep 5', lifecycle: 'interrupted' }] },
        },
      ];
      localStorage.setItem(
        'work:conversations:v1',
        JSON.stringify({ workspacePath: '/alpha', tabs: [{ id: 'tab0', activeAgent: 'codex', messages }], activeTabId: 'tab0' }),
      );
    });
    await page.goto(url);
    const status = page.locator('[data-native-chat-turn-status]').first();
    await status.waitFor();
    assert.equal(await status.getAttribute('aria-expanded'), 'false');
    assert.match(await status.innerText(), /已中断 · 1 分 2 秒/);
    const failure = page.locator('[data-native-chat-tool-run-failures="1"]');
    const summary = page.getByText('已运行 12 条命令 和 已读取 2 个文件', { exact: true });
    const color = (node) => node.evaluate((el) => getComputedStyle(el).color);
    await failure.waitFor();
    const red = await failure.evaluate((el) => {
      const ref = document.createElement('span');
      ref.style.color = 'var(--destructive)';
      el.append(ref);
      const value = getComputedStyle(ref).color;
      ref.remove();
      return value;
    });
    assert.match(await failure.innerText(), /1 个工具失败/);
    assert.equal(await color(failure), red);
    assert.ok(await failure.evaluate((el) => Number(getComputedStyle(el).fontWeight) >= 600));
    assert.notEqual(await color(status), red);
    assert.notEqual(await color(page.locator('[data-native-chat-tool-run-interrupted]')), red);
    assert.equal(await page.locator('[data-native-chat-tool-run-failures]').count(), 1);
    await failure.hover();
    assert.equal(await color(failure), red);
    await failure.click();
    assert.notEqual(await color(summary), red);
    const rows = page.locator('[data-native-chat-tool-run-members]');
    const failed = rows.getByText('pnpm test', { exact: true });
    await failed.hover();
    assert.equal(await color(failed), red);
    assert.notEqual(await color(rows.getByText('echo 0', { exact: true })), red);
    await failed.click();
    assert.equal(await color(rows.getByText('exit code 1', { exact: true })), red);
    await status.click();
    assert.equal(await status.getAttribute('aria-expanded'), 'false');
    await page.waitForFunction(() => {
      const panel = document.querySelector('[data-native-chat-tool-run-members]')?.closest('.native-chat-disclosure');
      return panel?.inert && panel.getBoundingClientRect().height === 0;
    });
  });
}
