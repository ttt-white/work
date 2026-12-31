import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { fixture, source } from '../support/messages-plugin.mjs';
import { previewPage } from '../support/preview.mjs';

const output = process.env.WORK_MESSAGES_MEDIA ?? '/tmp/work-messages-media';
mkdirSync(output, { recursive: true });
for (const theme of ['light', 'dark']) {
  test('重新截图 · Work Bot ' + theme, async (t) => {
    assert.ok(source, '先构建最新的消息插件');
    const { page, url } = await previewPage(t);
    await page.addInitScript({
      content:
        '(' +
        desktop +
        ')(' +
        JSON.stringify({ theme, agent: 'pi' }) +
        ');(' +
        fixture +
        ')(' +
        JSON.stringify({ source, installed: true, showcase: true }) +
        ')',
    });
    await page.goto(url);
    await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').click();
    const plugin = page.locator('[data-work-messages]');
    await plugin.getByText('需要继续处理时，也可以直接回复这条消息。', { exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const capture = (name) => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
    await capture('messages-' + theme);
    await plugin.getByRole('button', { name: 'Work Bot 设置', exact: true }).click();
    const settings = plugin.locator('[data-bot-panel="settings"]');
    await settings.getByRole('switch', { name: '派单前先确认建议' }).waitFor();
    await capture('settings-' + theme);
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    if (theme === 'light') {
      await page.evaluate(() => window.messagesTest.enableTasks());
      await plugin.getByRole('button', { name: '打开工作区对话', exact: true }).first().click();
      const task = plugin.getByRole('region', { name: '工作区对话', exact: true });
      await task.getByText('是否允许运行测试？', { exact: true }).waitFor();
      await capture('task-approval');
      await task.getByRole('button', { name: '允许本次', exact: true }).click();
      await page.waitForFunction(() =>
        window.messageCalls.some((c) => c.method === 'ControlTask' && c.args[0].action === 'allow'),
      );
      await page.evaluate(() => {
        window.messagesTest.task.completedAt = Date.now();
        window.messagesTest.task.status = 'completed';
        window.messagesTest.notify();
      });
      await plugin.getByRole('button', { name: '交付差异与验证', exact: true }).click();
      await page.getByRole('dialog').getByText('src/example.ts', { exact: true }).waitFor();
      await capture('delivery');
    }
  });
}
