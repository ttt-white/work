import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

function mobileFixture() {
  const original = window.mygo.callWith;
  window.continuations = [];
  window.followed = [];
  window.controls = [];
  window.mobileReads = 0;
  window.mygo.callWith = async (name, args, options) => {
    if (name === 'AppService.MobileChatContinuations') {
      window.mobileReads++;
      return structuredClone(window.continuations);
    }
    if (name === 'AppService.FollowMobileChatTurn') {
      window.followed.push(args[0]);
      const channel = args[1];
      channel.listener({ delta: '手机端的回复' });
      channel.listener({ approval: { id: 'mobile-approval', title: '手机操作', detail: 'echo reviewed' } });
      return new Promise((resolve) => {
        window.finishMobile = () => {
          channel.listener({ approvalResolved: 'mobile-approval' });
          channel.listener({ delta: '，已批准完成' });
          resolve({ usage: { tokens: 30, window: 32000 } });
        };
      });
    }
    if (name === 'AppService.ControlMobileChatTurn') {
      window.controls.push(args);
      window.finishMobile();
      return;
    }
    return original(name, args, options);
  };
}

test('电脑原标签页接收手机消息、处理审批并保留草稿，续聊使用同步后的消息身份', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'claude', leftSidebarView: 'workspaces' });
  await page.addInitScript(mobileFixture);
  await page.goto(url);
  const active = page.locator('[data-active-group]');
  const editor = active.locator('[data-native-chat-prompt-editor]:visible');
  await editor.fill('电脑最初的问题');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests?.length === 1);
  await active.getByText('完成', { exact: true }).first().waitFor();
  await editor.fill('电脑上尚未发送的草稿');
  await page.evaluate(() => {
    const req = window.requests[0];
    const task = {
      id: 'mobile-synced-0001',
      kind: 'chat',
      workspace: req.path,
      branch: req.branch,
      agent: req.agent,
      model: req.model,
      prompt: '手机继续原问题',
      startedAt: Date.now(),
      done: false,
      tabId: req.tabId,
      previousMessageId: req.messageId,
      messageId: 'mobile-reply-1',
      effort: 'high',
    };
    // A matching tab ID alone cannot import text from another branch.
    window.continuations = [{ ...task, id: 'wrong-branch', branch: 'other', prompt: '不应显示的手机消息' }, task];
  });
  await active.getByText('手机继续原问题', { exact: true }).waitFor();
  await active.getByText('手机端的回复', { exact: false }).waitFor();
  assert.equal(await editor.innerText(), '电脑上尚未发送的草稿');
  assert.equal(await active.getByText('不应显示的手机消息', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '批准', exact: true }).click();
  await active.getByText('手机端的回复，已批准完成', { exact: true }).waitFor();
  await page.waitForFunction(() => window.mobileReads >= 3);
  assert.deepEqual(await page.evaluate(() => window.followed), ['mobile-synced-0001']);
  assert.deepEqual(await page.evaluate(() => window.controls), [['mobile-synced-0001', 'allow', 'mobile-approval']]);
  assert.equal(await page.evaluate(() => window.requests.length), 1);
  assert.equal(await editor.innerText(), '电脑上尚未发送的草稿');
  await editor.fill('电脑接着问');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 2);
  const next = await page.evaluate(() => window.requests[1]);
  assert.equal(next.previousMessageId, 'mobile-reply-1');
  assert.ok(next.displayHistory.some((row) => row.text === '手机继续原问题'));
  assert.ok(next.displayHistory.some((row) => row.text === '手机端的回复，已批准完成'));
});
