import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { fixture, source } from '../support/md-bot.mjs';

for (const theme of ['light', 'dark'])
  test(theme + ' · MD 规则预览、人工验收、重试与停止', async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript({
      content:
        '(' + desktop + ')(' + JSON.stringify({ theme, agent: 'pi' }) + ');(' + fixture + ')(' + JSON.stringify({ source }) + ')',
    });
    await page.goto(url);
    const menu = page.locator('[data-app-rail-item="panel:local.work-md-bot/messages"]');
    await menu.click();
    const plugin = page.locator('[data-work-messages]');
    await plugin.getByRole('heading', { name: 'Work MD Bot', exact: true }).waitFor();
    await plugin.getByRole('button', { name: '选择规则所在项目', exact: true }).click();
    await plugin.getByText('规则与本机模型绑定', { exact: true }).waitFor();
    await plugin.getByRole('combobox', { name: '工作流', exact: true }).click();
    await page.getByRole('option', { name: '审阅流程 · review', exact: true }).click();
    await plugin.getByRole('button', { name: '审阅者', exact: true }).click();
    await page.locator('[data-agent-launch-picker]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
    const goal = plugin.getByRole('textbox', { name: '本次任务目标', exact: true });
    await goal.fill('按文档规则审阅本次中文输入');
    await plugin.getByText('查看 MD 规则原文', { exact: true }).click();
    await plugin.getByText('policy.md', { exact: true }).waitFor();
    await plugin.getByRole('button', { name: '生成执行预览', exact: true }).click();
    const confirm = plugin.getByRole('button', { name: '确认以上权限、命令和验收，执行计划', exact: true });
    await confirm.waitFor();
    assert.equal(await page.evaluate(() => window.mdCalls.some((c) => c.method === 'MDConfirm')), false);
    await plugin.getByText('任务指令与验收规则（含命令参数）', { exact: true }).click();
    await plugin.getByText('请按 MD 规则审阅。', { exact: false }).waitFor();
    await page.setViewportSize({ width: 600, height: 720 });
    assert.equal(await plugin.evaluate((el) => el.scrollWidth > el.clientWidth), false);
    await page.screenshot({ path: '/tmp/work-md-bot-preview-' + theme + '.png' });
    await confirm.click();
    await plugin.getByText('等待人工验收', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.mdCalls.filter((c) => c.method === 'MDConfirm').length), 1);
    await plugin.getByRole('textbox', { name: '验收说明', exact: true }).fill('请补充测试证据');
    await plugin.getByRole('button', { name: '退回', exact: true }).click();
    await plugin.getByText('验收失败', { exact: true }).waitFor();
    assert.equal(await plugin.getByRole('button', { name: '确认通过', exact: true }).count(), 0);
    await plugin.getByRole('button', { name: '重试同一交付的检查', exact: true }).click();
    await plugin.getByText('等待人工验收', { exact: true }).waitFor();
    await plugin.getByRole('button', { name: '停止本次运行', exact: true }).click();
    await plugin.getByText('本次运行已停止，请重新生成计划预览后再派发。', { exact: true }).waitFor();
    assert.equal(await plugin.getByRole('button', { name: '确认通过', exact: true }).count(), 0);
    const operations = await page.evaluate(() =>
      window.mdCalls.filter((c) => c.method.startsWith('MDVerification')).map((c) => c.args[0]),
    );
    assert.equal(operations.length, 2);
    assert.equal(operations[0].ref.dispatchId, 'dispatch_review');
    assert.ok(operations.every((op) => op.requestId && op.version === 'version_fixture'));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('[data-app-rail-item="workspaces"]').click();
    const count = await page.evaluate(() => window.mdCalls.filter((c) => c.method === 'MDHistory').length);
    await new Promise((resolve) => setTimeout(resolve, 2700));
    assert.equal(await page.evaluate(() => window.mdCalls.filter((c) => c.method === 'MDHistory').length), count);
    await menu.click();
    assert.equal(await goal.inputValue(), '按文档规则审阅本次中文输入');
  });
