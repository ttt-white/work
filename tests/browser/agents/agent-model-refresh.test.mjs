import assert from 'node:assert/strict';
import { test } from 'node:test';
import definitions from '../../../internal/backend/assets/data/agent_specs.json' with { type: 'json' };
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

for (const spec of definitions.filter((spec) => spec.modelDiscovery !== 'none')) {
  test(`${spec.label}: refreshing an existing chat uses the configured provider even when model labels match`, async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript(desktop, { theme: 'light', agent: spec.id, leftSidebarView: 'workspaces' });
    await page.addInitScript((agent) => {
      const old = {
        agent,
        value: 'old-provider/same-model',
        label: '同名模型',
        default: true,
        efforts: ['high'],
        defaultEffort: 'high',
      };
      const configured = { ...old, value: 'configured-provider/same-model', efforts: ['max'], defaultEffort: 'max' };
      const call = window.mygo.callWith;
      window.mygo.callWith = async (method, args, ...rest) => {
        const models = window.configurationChanged ? [configured] : [old];
        if (method === 'AppService.Catalog') return { models, unavailable: [] };
        if (method === 'AppService.Chat') {
          window.requests.push(args[0]);
          args[1].listener({ models: { agent, current: models[0].value, models } });
          args[1].listener({ delta: '测试完成' });
          return { usage: { tokens: 5, window: 8192 } };
        }
        return call(method, args, ...rest);
      };
    }, spec.id);
    await page.goto(url);
    const editor = page.locator('[data-active-group] [data-native-chat-prompt-editor]');
    await editor.fill('建立旧会话');
    await editor.press('Enter');
    await page.waitForFunction(() => window.requests.length === 1);
    await page.getByRole('button', { name: '发送', exact: true }).waitFor();
    await page.locator('[data-native-chat-model-picker]:visible').click();
    const picker = page.locator('[data-agent-launch-picker]');
    const option = picker.locator('[cmdk-item]').filter({ hasText: '同名模型' });
    await option.waitFor();
    assert.equal(await option.getAttribute('data-value'), `${spec.id}:old-provider/same-model`);
    await page.evaluate(() => {
      window.configurationChanged = true;
    });
    await picker.getByRole('button', { name: '刷新本机模型' }).click();
    await page.waitForFunction(
      (agent) =>
        document.querySelector('[data-agent-launch-picker] [cmdk-item]')?.getAttribute('data-value') ===
        `${agent}:configured-provider/same-model`,
      spec.id,
    );
    await page.keyboard.press('Escape');
    await editor.fill('验证新的供应商');
    await editor.press('Enter');
    await page.waitForFunction(() => window.requests.length === 2);
    const request = await page.evaluate(() => window.requests[1]);
    assert.equal(request.agent, spec.id);
    assert.equal(request.model, 'configured-provider/same-model');
    assert.equal(request.effort, 'max');
  });
}
