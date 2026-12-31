import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

test('DSH refresh replaces a stale session menu and sends the chosen CC Switch provider model', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'dsh', leftSidebarView: 'workspaces' });
  await page.addInitScript(() => {
    const official = {
      agent: 'dsh',
      value: JSON.stringify(['deepseek-official', 'deepseek-v4-flash']),
      label: 'deepseek-v4-flash',
      default: true,
      efforts: ['off', 'low', 'high', 'max'],
      defaultEffort: 'high',
    };
    const miniMax = {
      agent: 'dsh',
      value: JSON.stringify(['cc-switch-mini-max', 'MiniMax-M3.1-Flash']),
      label: 'MiniMax-M3.1-Flash',
      default: false,
      efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'max',
    };
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'AppService.Catalog') {
        if (window.failModelRefresh) throw new Error('模型读取失败');
        return { models: window.ccSwitchSynced ? [miniMax, official] : [official], unavailable: [] };
      }
      if (method === 'AppService.Chat') {
        window.requests.push(args[0]);
        args[1].listener({
          models: {
            agent: 'dsh',
            current: args[0].model || official.value,
            models: window.ccSwitchSynced ? [miniMax, official] : [official],
          },
        });
        args[1].listener({ delta: '测试完成' });
        return { usage: { tokens: 5, window: 8192 } };
      }
      return call(method, args, ...rest);
    };
  });
  await page.goto(url);
  const editor = page.locator('[data-active-group] [data-native-chat-prompt-editor]');
  await editor.fill('先建立旧会话');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await page.getByRole('button', { name: '发送', exact: true }).waitFor();
  await page.locator('[data-native-chat-model-picker]:visible').click();
  const picker = page.locator('[data-agent-launch-picker]');
  await picker.waitFor();
  const officialOption = picker.locator('[cmdk-item]').filter({ hasText: 'deepseek-v4-flash' });
  const miniMaxOption = picker.locator('[cmdk-item]').filter({ hasText: 'MiniMax-M3.1-Flash' });
  await officialOption.waitFor();
  assert.equal(await miniMaxOption.count(), 0);
  await page.evaluate(() => {
    window.ccSwitchSynced = true;
    window.failModelRefresh = true;
  });
  const refresh = picker.getByRole('button', { name: '刷新本机模型' });
  await refresh.click();
  await picker.getByText('无法加载模型：模型读取失败', { exact: true }).waitFor();
  assert.equal(await officialOption.count(), 1);
  await page.evaluate(() => {
    window.failModelRefresh = false;
  });
  await refresh.click();
  await miniMaxOption.click();
  await picker.getByRole('slider').press('End');
  await page.keyboard.press('Escape');
  await editor.fill('验证新供应商');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 2);
  const request = await page.evaluate(() => window.requests[1]);
  assert.equal(request.agent, 'dsh');
  assert.equal(request.model, JSON.stringify(['cc-switch-mini-max', 'MiniMax-M3.1-Flash']));
  assert.equal(request.effort, 'max');
});
