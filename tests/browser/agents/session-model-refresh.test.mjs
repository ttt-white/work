import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

async function open(t) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'hermes', leftSidebarView: 'workspaces' });
  await page.addInitScript(() => {
    const old = {
      agent: 'hermes',
      value: 'provider/old',
      label: '原生旧模型',
      default: true,
      efforts: ['high'],
      defaultEffort: 'high',
    };
    const current = { ...old, value: 'provider/current', label: '原生新模型', efforts: ['max'], defaultEffort: 'max' };
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'AppService.Catalog')
        return { models: [], unavailable: [], agents: [{ agent: 'hermes', state: 'session', chat: true }] };
      if (method === 'AppService.Chat') {
        window.requests.push(args[0]);
        const models = window.removedModel ? [current] : [old, { ...current, default: false, efforts: [], defaultEffort: '' }];
        const publish = () => args[1].listener({ models: { agent: 'hermes', current: models[0].value, models } });
        publish();
        // Some peers emit no model metadata while another setting changes.
        args[1].listener({ models: { agent: 'hermes', current: '', models: [] } });
        if (window.removedModel && args[0].model === old.value)
          throw new Error('智能体无法应用当前模型、推理强度或模式，请刷新并重新选择');
        args[1].listener({ delta: '原生模型校验完成' });
        if (window.holdTurn)
          await new Promise((resolve) => {
            window.completeNativeTurn = () => {
              publish();
              resolve();
            };
          });
        return { usage: { tokens: 5, window: 8192 } };
      }
      return call(method, args, ...rest);
    };
  });
  await page.goto(url);
  const editor = page.locator('[data-active-group] [data-native-chat-prompt-editor]');
  const modelButton = page.locator('[data-native-chat-model-picker]:visible');
  const picker = page.locator('[data-agent-launch-picker]');
  return { page, editor, modelButton, picker };
}

test('session-only discovery preserves its menu on refresh and repairs a removed model before retry', async (t) => {
  const { page, editor, modelButton, picker } = await open(t);
  await editor.fill('第一次发现模型');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await page.getByRole('button', { name: '发送', exact: true }).waitFor();
  await modelButton.click();
  const old = picker.locator('[cmdk-item]').filter({ hasText: '原生旧模型' });
  await old.waitFor();
  const refresh = picker.getByRole('button', { name: '刷新本机模型' });
  await refresh.click();
  await page.waitForFunction(() => !document.querySelector('[aria-label="刷新本机模型"]')?.disabled);
  assert.equal(await old.count(), 1);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.removedModel = true;
  });
  await editor.fill('使用已变化的配置');
  await editor.press('Enter');
  await page.getByText('智能体无法应用当前模型、推理强度或模式，请刷新并重新选择', { exact: true }).waitFor();
  await modelButton.click();
  await picker.locator('[cmdk-item]').filter({ hasText: '原生新模型' }).waitFor();
  assert.equal(await old.count(), 0);
  await page.keyboard.press('Escape');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 3);
  assert.equal(await page.evaluate(() => window.requests[2].model), 'provider/current');
  assert.equal(await page.evaluate(() => window.requests[2].effort), 'max');
});

test('a native update during a running turn preserves the user model choice for the next turn', async (t) => {
  const { page, editor, modelButton, picker } = await open(t);
  await page.evaluate(() => {
    window.holdTurn = true;
  });
  await editor.fill('运行中的请求');
  await editor.press('Enter');
  await page.waitForFunction(() => window.completeNativeTurn);
  await modelButton.click();
  assert.equal(await picker.getByRole('button', { name: '刷新本机模型' }).isDisabled(), true);
  await picker.locator('[cmdk-item]').filter({ hasText: '原生新模型' }).click();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.holdTurn = false;
    window.completeNativeTurn();
  });
  await page.getByRole('button', { name: '发送', exact: true }).waitFor();
  await editor.fill('下一轮使用新模型');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 2);
  assert.equal(await page.evaluate(() => window.requests[1].model), 'provider/current');
});
