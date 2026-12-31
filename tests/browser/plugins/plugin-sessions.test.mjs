import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { fixture } from '../support/messages-plugin.mjs';
import { previewPage } from '../support/preview.mjs';

function historyPanel({ React }) {
  return {
    Component({ work }) {
      const open = async () => {
        window.historyResult = null;
        const controller = new AbortController();
        window.cancelHistory = () => controller.abort();
        window.historyResult = await work.host.request(
          { id: 'open-one', method: 'work.openSession', params: window.historyInput },
          { signal: controller.signal },
        );
      };
      return React.createElement(
        'button',
        { onClick: open, disabled: !work.host.has('work.openSession') || work.host.has('work.resolveSession') },
        '打开原会话',
      );
    },
  };
}

function historyBridge() {
  const base = window.mygo.callWith;
  const row = {
    id: 'pi:one',
    agent: 'pi',
    model: 'pi',
    title: '会话摘要',
    projectPath: '/alpha',
    filePath: '/private/one.jsonl',
    updatedAt: 100,
    messages: [{ role: 'user', text: '会话摘要' }],
  };
  window.historyInput = { record: { id: 'pi:one', filePath: '/forged.jsonl' } };
  window.historyResolutions = [];
  window.historyReads = [];
  window.mygo.callWith = async (method, args, opts) => {
    if (method === 'PluginService.ReactPanel') {
      const panel = await base(method, args, opts);
      panel.methods.push('work.openSession');
      return panel;
    }
    if (method === 'PluginService.FrameCall' && args[3] === 'work.resolveSession') {
      const input = JSON.parse(args[4]);
      window.historyResolutions.push(input);
      if (input.sessionRef === 'slow') await new Promise((resolve) => (window.finishHistory = resolve));
      return JSON.stringify(row);
    }
    if (method === 'AppService.SessionDetail') {
      window.historyReads.push(args);
      if (window.historyInput.sessionRef === 'deleted') throw new Error('已删除');
      return { ...row, messages: [{ role: 'user', markdown: '这是原始的完整会话', timestamp: 100 }] };
    }
    return base(method, args, opts);
  };
}

test('历史会话拒绝自填路径和取消后的迟到结果，读取成功才显示原记录', async (t) => {
  const { page, url } = await previewPage(t);
  const plugin = JSON.stringify({ source: 'export default ' + historyPanel, installed: true });
  await page.addInitScript({
    content: '(' + desktop + ')({theme:"light",agent:"pi"});(' + fixture + ')(' + plugin + ');(' + historyBridge + ')()',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').click();
  const open = page.getByRole('button', { name: '打开原会话' });
  await open.click();
  await page.waitForFunction(() => window.historyResult?.error?.message.includes('刷新'));
  assert.deepEqual(await page.evaluate(() => window.historyResolutions), []);
  await page.evaluate(() => (window.historyInput = { sessionRef: 'slow' }));
  await open.click();
  await page.waitForFunction(() => !!window.finishHistory);
  await page.evaluate(() => {
    window.cancelHistory();
    window.finishHistory();
  });
  await page.waitForFunction(() => window.historyResult?.error?.code === 'CANCELLED');
  assert.deepEqual(await page.evaluate(() => window.historyReads), []);
  await page.evaluate(() => (window.historyInput = { sessionRef: 'deleted' }));
  await open.click();
  await page.waitForFunction(() => window.historyResult?.error?.message.includes('刷新'));
  await page.evaluate(() => (window.historyInput = { sessionRef: 'current' }));
  await open.click();
  await page.getByText('这是原始的完整会话', { exact: true }).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.historyResult), { id: 'open-one', ok: true, result: { opened: true } });
  assert.deepEqual(await page.evaluate(() => window.historyReads), [
    ['/private/one.jsonl', 'pi'],
    ['/private/one.jsonl', 'pi'],
  ]);
});
