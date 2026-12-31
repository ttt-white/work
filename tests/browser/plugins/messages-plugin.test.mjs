import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { fixture, source } from '../support/messages-plugin.mjs';
async function assertPanelTop(plugin, panel) {
  const tools = await plugin.locator('[data-bot-sidebar] .app-right-header').boundingBox();
  const body = await panel.boundingBox();
  const header = await panel.locator('header').first().boundingBox();
  assert.ok(Math.abs(body.y - tools.y - tools.height) <= 1, '面板紧接工具栏，没有额外顶部占位');
  assert.ok(Math.abs(header.y - body.y) <= 1, '面板标题紧靠内容顶部');
}
for (const theme of ['light', 'dark'])
  test(
    theme + ' · 保留 Work 消息三栏、右侧设置、提及和草稿交互',
    { skip: !source && 'Build the message plugin first' },
    async (t) => {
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
          JSON.stringify({ source, installed: true }) +
          ')',
      });
      await page.goto(url);
      const menu = page.locator('[data-app-rail-item="panel:local.work-messages/messages"]');
      await menu.click();
      const plugin = page.locator('[data-work-messages]');
      await plugin.getByText('插件服务已就绪', { exact: true }).waitFor();
      await page.screenshot({ path: '/tmp/work-messages-initial-' + theme + '.png' });
      assert.deepEqual(await plugin.getByRole('tablist', { name: '消息分类' }).getByRole('tab').allTextContents(), [
        '全部',
        '私信',
        '话题',
      ]);
      const list = plugin.getByRole('complementary', { name: '消息列表' });
      assert.equal(await list.evaluate((el) => Math.round(el.getBoundingClientRect().width)), 280);
      const category = plugin.getByRole('tablist', { name: '消息分类' });
      const listBox = await list.boundingBox();
      const categoryBox = await category.boundingBox();
      const pageBox = await plugin.getByRole('main', { name: '消息', exact: true }).boundingBox();
      assert.ok(categoryBox.y - listBox.y <= 6, '分类栏只保留正常的顶部间距');
      assert.ok(listBox.y - pageBox.y <= 1, '列表不再重复预留宿主标题栏高度');
      await plugin.getByRole('button', { name: 'Work Bot 设置', exact: true }).click();
      const panel = plugin.locator('[data-bot-panel="settings"]');
      await panel.getByRole('switch', { name: '派单前先确认建议' }).waitFor();
      await assertPanelTop(plugin, panel);
      await page.screenshot({ path: '/tmp/work-messages-settings-' + theme + '.png' });
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await plugin.getByRole('button', { name: '更多', exact: true }).click();
      await page.getByRole('menuitem', { name: '编辑助手', exact: true }).click();
      const editor = plugin.getByRole('region', { name: '编辑助手' });
      await editor.getByRole('textbox', { name: '助手职责' }).waitFor();
      await assertPanelTop(plugin, editor);
      await editor.getByRole('button', { name: '选择模型', exact: true }).click();
      await page.locator('[data-agent-launch-picker]').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('[data-agent-launch-picker]').waitFor({ state: 'hidden' });
      await editor.getByRole('button', { name: '关闭编辑助手', exact: true }).click();
      await plugin.getByRole('button', { name: '收件箱', exact: true }).click();
      const inbox = plugin.locator('[data-bot-inbox]');
      await inbox.getByRole('heading', { name: '收件箱', exact: true }).waitFor();
      await assertPanelTop(plugin, inbox);
      await page.setViewportSize({ width: 600, height: 700 });
      await assertPanelTop(plugin, inbox);
      await inbox.getByRole('button', { name: '关闭收件箱', exact: true }).click();
      await page.setViewportSize({ width: 1280, height: 800 });
      const composer = plugin.getByRole('textbox', { name: '输入消息', exact: true });
      await composer.click();
      await composer.pressSequentially('@');
      await plugin.locator('[data-bot-mentions]').waitFor();
      await page.keyboard.press('Escape');
      await plugin.locator('[data-bot-mentions]').waitFor({ state: 'hidden' });
      await composer.fill('跨页面草稿');
      await page.locator('[data-app-rail-item="workspaces"]').click();
      await menu.click();
      assert.equal(await composer.inputValue(), '跨页面草稿');
      await plugin.getByRole('button', { name: '添加内容', exact: true }).click();
      await page.getByRole('menuitem', { name: '自定义任务', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.screenshot({ path: '/tmp/work-messages-' + theme + '.png' });
      await composer.press('Enter');
      await page.waitForFunction(() => window.messageCalls.some((c) => c.method === 'SendMessage'));
      assert.equal(await page.evaluate(() => window.messageCalls.filter((c) => c.method === 'SendMessage').length), 1);
      await plugin.getByRole('searchbox', { name: '搜索消息' }).fill('不存在');
      await plugin.getByText('没有匹配的消息', { exact: true }).waitFor();
      assert.equal(await composer.isVisible(), true);
      await page.setViewportSize({ width: 600, height: 700 });
      await plugin.getByRole('button', { name: 'Work Bot 设置', exact: true }).click();
      await plugin.getByRole('switch', { name: '派单前先确认建议' }).waitFor();
      await assertPanelTop(plugin, panel);
      await page.keyboard.press('Escape');
      await category.waitFor();
      const narrowMain = await plugin.getByRole('main', { name: '消息', exact: true }).boundingBox();
      const listAtTop = await list.boundingBox();
      const categoryAtTop = await category.boundingBox();
      const toolsAtTop = await plugin.getByRole('group', { name: '消息面板工具' }).boundingBox();
      assert.ok(Math.abs(listAtTop.y - narrowMain.y) <= 1, '窄窗口列表顶部不留整行空白');
      assert.ok(categoryAtTop.x + categoryAtTop.width <= toolsAtTop.x, '分类栏避开右侧工具');
      await plugin.getByRole('searchbox', { name: '搜索消息' }).fill('');
      await plugin.locator('[data-conversation="dm_work"]').click();
      await composer.waitFor();
      const threadHeader = await plugin.locator('[data-rail-page-header]').boundingBox();
      assert.ok(Math.abs(threadHeader.y - narrowMain.y) <= 1, '窄窗口会话标题靠顶');
      const more = await plugin.getByRole('button', { name: '更多', exact: true }).boundingBox();
      assert.ok(more.x + more.width <= toolsAtTop.x, '窄窗口会话菜单避开右侧工具');
      await page.screenshot({ path: '/tmp/work-messages-thread-narrow-' + theme + '.png' });
      await plugin.getByRole('button', { name: '返回消息列表', exact: true }).click();
      const narrowList = await list.boundingBox();
      const narrowCategory = await category.boundingBox();
      assert.ok(narrowCategory.y - narrowList.y <= 6, '窄窗口分类栏也保持紧凑间距');
      assert.equal(await plugin.evaluate((el) => el.scrollWidth > el.clientWidth), false);
      await page.screenshot({ path: '/tmp/work-messages-narrow-' + theme + '.png' });
    },
  );
test('未安装插件时没有消息菜单且不访问消息服务', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' + desktop + ')({theme:"light",agent:"pi"});(' + fixture + ')(' + JSON.stringify({ source: '', installed: false }) + ')',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="workspaces"]').waitFor();
  assert.equal(await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.messageCalls), []);
});
test('保留任务记录、审批和交付差异的原 Work 界面', { skip: !source }, async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' +
      desktop +
      ')({theme:"light",agent:"pi"});(' +
      fixture +
      ')(' +
      JSON.stringify({ source, installed: true, tasks: true }) +
      ')',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').click();
  const plugin = page.locator('[data-work-messages]');
  await plugin.getByText('插件服务已就绪', { exact: true }).waitFor();
  const composer = plugin.getByRole('textbox', { name: '输入消息', exact: true });
  await composer.fill('消息页面保留的草稿');
  await page.setViewportSize({ width: 600, height: 700 });
  const queue = plugin.locator('[data-bot-queue]');
  await queue.waitFor();
  const queueBox = await queue.boundingBox();
  const mainBox = await plugin.getByRole('main', { name: '消息', exact: true }).boundingBox();
  const toolsBox = await plugin.getByRole('group', { name: '消息面板工具' }).boundingBox();
  const queueMenu = await queue.getByRole('button', { name: '任务列表', exact: true }).boundingBox();
  assert.ok(Math.abs(queueBox.y - mainBox.y) <= 1, '窄窗口有任务时以实际队列填充顶部');
  assert.ok(queueMenu.x + queueMenu.width <= toolsBox.x, '任务队列菜单避开右侧工具');
  await page.screenshot({ path: '/tmp/work-messages-queue-narrow.png' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await plugin.getByRole('button', { name: '打开工作区对话', exact: true }).first().click();
  await plugin
    .getByRole('region', { name: '工作区对话', exact: true })
    .getByText('是否允许运行测试？', { exact: true })
    .waitFor();
  const task = plugin.getByRole('region', { name: '工作区对话', exact: true });
  const sidebar = plugin.getByRole('complementary', { name: '消息右侧栏', exact: true });
  const toggle = plugin.getByRole('button', { name: '切换消息右侧栏', exact: true });
  async function assertTaskHeader() {
    const taskBox = await task.boundingBox();
    const headerBox = await task.locator('header').first().boundingBox();
    const mainBox = await plugin.getByRole('main', { name: '消息', exact: true }).boundingBox();
    const toolsBox = await sidebar.locator('.app-right-header').boundingBox();
    assert.ok(Math.abs(taskBox.y - mainBox.y) <= 1, '工作区对话从页面顶部开始');
    assert.ok(Math.abs(headerBox.y - taskBox.y) <= 1, '工作区标题上方没有重复的标题栏占位');
    assert.ok(Math.abs(headerBox.y - toolsBox.y) <= 1, '工作区标题与右侧工具栏顶部对齐');
    assert.ok(Math.abs(headerBox.height - toolsBox.height) <= 1, '工作区标题与右侧工具栏等高');
    const closeBox = await task.getByRole('button', { name: '关闭工作区对话', exact: true }).boundingBox();
    const sidebarBox = await sidebar.boundingBox();
    assert.ok(closeBox.x + closeBox.width <= sidebarBox.x, '关闭对话按钮避开右侧工具');
    assert.equal(await plugin.evaluate((el) => el.scrollWidth > el.clientWidth), false);
  }
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await assertTaskHeader();
  await plugin.getByRole('button', { name: 'Work Bot 设置', exact: true }).click();
  await plugin.getByRole('switch', { name: '派单前先确认建议' }).waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await assertTaskHeader();
  await page.screenshot({ path: '/tmp/work-messages-task.png' });
  await page.setViewportSize({ width: 600, height: 700 });
  await plugin.getByRole('switch', { name: '派单前先确认建议' }).waitFor({ state: 'hidden' });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await assertTaskHeader();
  await page.screenshot({ path: '/tmp/work-messages-task-narrow.png' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await plugin.getByRole('switch', { name: '派单前先确认建议' }).waitFor();
  await toggle.click();
  await plugin.getByRole('switch', { name: '派单前先确认建议' }).waitFor({ state: 'hidden' });
  await assertTaskHeader();
  await plugin
    .getByRole('region', { name: '工作区对话', exact: true })
    .getByRole('button', { name: '允许本次', exact: true })
    .click();
  await page.waitForFunction(() => window.messageCalls.some((c) => c.method === 'ControlTask' && c.args[0].action === 'allow'));
  await page.evaluate(() => {
    window.messagesTest.task.completedAt = Date.now();
    window.messagesTest.task.status = 'completed';
    window.messagesTest.notify();
  });
  await plugin.getByRole('button', { name: '交付差异与验证', exact: true }).click();
  await page.getByRole('dialog').getByText('src/example.ts', { exact: true }).waitFor();
  await page
    .getByRole('dialog')
    .getByText(/pnpm typecheck/)
    .waitFor();
  await page.keyboard.press('Escape');
  await plugin.getByRole('button', { name: '关闭工作区对话', exact: true }).click();
  assert.equal(await composer.inputValue(), '消息页面保留的草稿');
});

test('话题中回复复用原生工作区聊天，打开不自动发送，再打开复用同一会话', { skip: !source }, async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' + desktop + ')({theme:"light",agent:"pi"});(' + fixture + ')(' + JSON.stringify({ source, installed: true }) + ')',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').click();
  const plugin = page.locator('[data-work-messages]');
  await plugin.getByText('插件服务已就绪', { exact: true }).waitFor();
  await plugin.getByRole('button', { name: '在话题中回复', exact: true }).click();
  const topic = plugin.getByRole('region', { name: '话题工作区', exact: true });
  const chat = topic.locator('[data-native-chat-pane]');
  await chat.getByText('插件服务已就绪', { exact: true }).waitFor();
  await assertPanelTop(plugin, topic);
  await page.setViewportSize({ width: 600, height: 700 });
  await assertPanelTop(plugin, topic);
  await page.setViewportSize({ width: 1280, height: 800 });
  const tabId = await chat.getAttribute('data-native-chat-pane');
  assert.deepEqual(await page.evaluate(() => window.requests), []);
  const editor = chat.locator('[data-native-chat-prompt-editor]');
  await editor.click();
  await editor.pressSequentially('继续检查');
  await editor.press('Enter');
  await chat.getByText('完成', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.requests.length), 1);
  await topic.getByRole('button', { name: '关闭话题', exact: true }).click();
  await plugin.getByRole('button', { name: '在话题中回复', exact: true }).first().click();
  await chat.getByText('完成', { exact: true }).waitFor();
  assert.equal(await chat.getAttribute('data-native-chat-pane'), tabId);
  assert.equal(await page.evaluate(() => window.requests.length), 1);
});

function readMethodsFactory({ React }) {
  return {
    Component: function ReadMethods({ work }) {
      const [status, setStatus] = React.useState('');
      React.useEffect(() => {
        let live = true;
        void Promise.allSettled([
          work.host.call('work.context'),
          work.host.call('work.chooseProject'),
          work.host.call('work.openSession', { record: { id: 'session', filePath: '/alpha/session' } }),
        ]).then((results) => {
          if (live) setStatus(results.map((result) => result.status).join(','));
        });
        return () => {
          live = false;
        };
      }, [work]);
      return React.createElement('p', { 'data-read-denials': status }, status);
    },
  };
}
test('声明读取能力但尚未授权时，公共上下文、项目选择和历史对话接口拒绝读取', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' +
      desktop +
      ')({theme:"light",agent:"pi"});(' +
      fixture +
      ')(' +
      JSON.stringify({ source: 'export default ' + readMethodsFactory + ';', installed: true, granted: false }) +
      ')',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').click();
  await page.locator('[data-read-denials="rejected,rejected,rejected"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.requests), []);
});

function controlledFactory({ React }) {
  window.controlledEvents = [];
  return {
    Component: function Controlled({ ui }) {
      const [draft, onDraft] = React.useState('草稿');
      const [target, onChange] = React.useState(null);
      const [options, setOptions] = React.useState({ capabilities: false, working: true, canRetry: false });
      window.setControlledOptions = setOptions;
      return React.createElement(ui.Chat, {
        id: 'capabilities',
        title: '能力测试',
        draft,
        onDraft,
        messages: [
          { id: 'user', role: 'user', markdown: '用户正文', timestamp: 1 },
          { id: 'assistant', role: 'assistant', markdown: '助手正文', timestamp: 2 },
        ],
        working: options.working,
        onSend: (value, context) => {
          window.controlledEvents.push({ action: 'send', value, context });
          onDraft('');
          onChange(null);
        },
        ...(options.capabilities
          ? {
              reply: { target, onChange },
              onStop: () => {
                window.controlledEvents.push({ action: 'stop' });
                setOptions((o) => ({ ...o, working: false }));
              },
              onRetry: (id) => window.controlledEvents.push({ action: 'retry', id }),
              canRetry: () => options.canRetry,
            }
          : {}),
        renderMessage: (message) => React.createElement('span', { 'data-chat-extra': message.id }, '附加内容 ' + message.id),
      });
    },
  };
}

test('受控聊天仅显示声明的动作，并为两种角色渲染一次附加内容', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content:
      '(' +
      desktop +
      ')({theme:"light",agent:"pi"});(' +
      fixture +
      ')(' +
      JSON.stringify({ source: 'export default ' + controlledFactory + ';', installed: true }) +
      ')',
  });
  await page.goto(url);
  await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').click();
  const chat = page.locator('[data-plugin-renderer="react"] [data-native-chat-root]');
  await chat.getByText('助手正文', { exact: true }).waitFor();
  for (const name of ['回复', '重新回答', '停止生成'])
    assert.equal(await chat.getByRole('button', { name, exact: true }).count(), 0);
  assert.equal(await chat.getByRole('button', { name: '发送', exact: true }).isDisabled(), true);
  for (const id of ['user', 'assistant']) assert.equal(await chat.locator('[data-chat-extra="' + id + '"]').count(), 1);
  await page.evaluate(() => window.setControlledOptions({ capabilities: true, working: false, canRetry: false }));
  const user = chat.locator('[data-native-chat-message-id="user"]');
  await user.hover();
  await user.getByRole('button', { name: '回复', exact: true }).click();
  const editor = chat.locator('[data-native-chat-prompt-editor]');
  await editor.click();
  await editor.press('ControlOrMeta+A');
  await editor.pressSequentially('带引用发送');
  await chat.locator('[data-native-chat-prompt-editor]').press('Enter');
  await page.waitForFunction(() => window.controlledEvents.length === 1);
  assert.deepEqual(await page.evaluate(() => window.controlledEvents[0]), {
    action: 'send',
    value: '带引用发送',
    context: { replyTo: { messageId: 'user', author: 'user', excerpt: '用户正文' } },
  });
  const retry = chat.getByRole('button', { name: '重新回答', exact: true });
  assert.equal(await retry.isDisabled(), true);
  await page.evaluate(() => window.setControlledOptions({ capabilities: true, working: false, canRetry: true }));
  await retry.click();
  await page.waitForFunction(() => window.controlledEvents.length === 2);
  assert.deepEqual(await page.evaluate(() => window.controlledEvents[1]), { action: 'retry', id: 'assistant' });
  await page.evaluate(() => window.setControlledOptions({ capabilities: true, working: true, canRetry: true }));
  await chat.getByRole('button', { name: '停止生成', exact: true }).click();
  await page.waitForFunction(() => window.controlledEvents.length === 3);
  assert.deepEqual(await page.evaluate(() => window.controlledEvents[2]), { action: 'stop' });
});

test(
  '消息插件保留原引用样式，失败保留引用，取消和切换会话正确恢复',
  { skip: !source && 'Set WORK_MESSAGES_PACKAGE to the built plugin' },
  async (t) => {
    const { page, url } = await previewPage(t);
    await page.addInitScript({
      content:
        '(' +
        desktop +
        ')({theme:"light",agent:"pi"});(' +
        fixture +
        ')(' +
        JSON.stringify({ source, installed: true, twoTopics: true }) +
        ')',
    });
    await page.goto(url);
    await page.locator('[data-app-rail-item="panel:local.work-messages/messages"]').click();
    const plugin = page.locator('[data-work-messages]');
    await plugin.getByText('插件服务已就绪', { exact: true }).waitFor();
    assert.equal(await plugin.getByRole('button', { name: '引用回复', exact: true }).count(), 0);
    assert.equal(await plugin.getByRole('button', { name: '重新回答', exact: true }).count(), 0);
    const editor = plugin.getByRole('textbox', { name: '输入消息', exact: true });
    await plugin.locator('[data-message-id="1"]').getByRole('button', { name: '回复', exact: true }).click();
    await editor.click();
    await editor.pressSequentially('引用助手');
    await editor.press('Enter');
    await plugin.locator('[data-message-id="2"]').locator('[data-bot-quote]').waitFor();
    assert.equal(await plugin.locator('[data-bot-quote]').count(), 1);
    assert.equal(await page.evaluate(() => window.messageCalls.find((c) => c.method === 'SendMessage').args[0].replyTo), 1);
    assert.equal(await plugin.getByRole('button', { name: '取消回复', exact: true }).count(), 0);
    await plugin.locator('[data-message-id="2"]').hover();
    await plugin.locator('[data-message-id="2"]').getByRole('button', { name: '回复', exact: true }).click();
    await page.evaluate(() => {
      window.messagesTest.failNextSend = true;
    });
    await editor.click();
    await editor.pressSequentially('引用用户');
    await page.waitForFunction(() => window.messageCalls.filter((c) => c.method === 'SendMessage').length === 1);
    await editor.press('Enter');
    await plugin.getByRole('alert').filter({ hasText: '模拟发送失败' }).waitFor();
    assert.equal(await editor.inputValue(), '引用用户');
    await plugin.getByRole('button', { name: '取消回复', exact: true }).waitFor();
    await editor.press('Enter');
    await plugin.locator('[data-message-id="3"]').locator('[data-bot-quote]').waitFor();
    assert.deepEqual(
      await page.evaluate(() =>
        window.messageCalls
          .filter((c) => c.method === 'SendMessage')
          .slice(1)
          .map((c) => c.args[0].replyTo),
      ),
      [2, 2],
    );
    await plugin.locator('[data-message-id="2"]').hover();
    await plugin.locator('[data-message-id="2"]').getByRole('button', { name: '回复', exact: true }).click();
    await plugin.getByRole('button', { name: '取消回复', exact: true }).click();
    await editor.click();
    await editor.pressSequentially('取消后发送');
    await editor.press('Enter');
    await plugin.getByText('取消后发送', { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => window.messageCalls.filter((c) => c.method === 'SendMessage').at(-1).args[0].replyTo),
      undefined,
    );
    await plugin.locator('[data-message-id="2"]').hover();
    await plugin.locator('[data-message-id="2"]').getByRole('button', { name: '回复', exact: true }).click();
    await plugin.locator('[data-conversation=second-topic]').click();
    await editor.waitFor();
    assert.equal(await plugin.getByRole('button', { name: '取消回复', exact: true }).count(), 0);
  },
);
