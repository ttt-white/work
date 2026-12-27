import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

async function open(t, agent = 'pi') {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme: 'light', agent });
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    const commands = [
      { name: 'mcp', description: 'MCP Server Status' },
      { name: 'mcp-adapter', description: 'Manage adapter' },
    ];
    window.mcpReads = [];
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'AppService.SlashCommands') return { ...(await call(method, args, options)), commands };
      if (method === 'AppService.Chat') {
        window.turnSignal = options.signal;
        args[1].listener({ commands: { agent: args[0].agent, commands, skills: [] } });
      }
      if (method === 'AppService.McpServers') {
        window.mcpReads.push(args);
        if (window.failMcp) throw new Error('无法读取 MCP 配置');
        return {
          agent: args[1],
          reportsStatus: false,
          servers: [{ name: 'context7', source: 'project', enabled: true, canToggle: false, status: 'unreported' }],
        };
      }
      return call(method, args, options);
    };
  });
  const dock = page.locator('[data-native-chat-dock-pinned]');
  const editor = dock.locator('[data-native-chat-prompt-editor]');
  const tray = page.locator('[data-native-chat-mcp-tray]');
  const server = tray.getByText('context7', { exact: true });
  const prompts = () => page.evaluate(() => window.requests.map((request) => request.displayPrompt));
  return { page, editor, dock, tray, server, prompts };
}

test('Pi /mcp overrides the extension on Enter, click and direct send without producing a message', async (t) => {
  const { page, editor, dock, tray, server, prompts } = await open(t);
  for (const action of ['Enter', 'click', 'send', 'dismiss', 'paste']) {
    await editor.focus();
    await page.keyboard.insertText(action === 'dismiss' || action === 'paste' ? '  /MCP' : '/mcp');
    await page.getByRole('option').filter({ hasText: '/mcp-adapter' }).waitFor();
    const selected = page.getByRole('option', { selected: true });
    assert.match(await selected.innerText(), /管理 MCP 服务器/);
    if (action === 'click') await selected.click();
    else if (action === 'send') await dock.getByRole('button', { name: '发送', exact: true }).click();
    else {
      if (action === 'dismiss') await editor.press('Escape');
      await editor.press('Enter');
    }
    await server.waitFor();
    assert.equal((await editor.innerText()).trim(), '');
    assert.deepEqual(await prompts(), []);
    assert.equal(await page.locator('[data-native-chat-row-key], [data-queued-message-id]').count(), 0);
    await page.keyboard.press('Escape');
    await tray.waitFor({ state: 'detached' });
  }
  assert.deepEqual(await page.evaluate(() => window.mcpReads), Array(5).fill(['/alpha', 'pi']));
  await editor.fill('请说明 /mcp 的用法');
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  assert.deepEqual(await prompts(), ['请说明 /mcp 的用法']);
});

test('/mcp completion and configuration retry preserve the rest of the draft, skill and attachment', async (t) => {
  const { page, editor, dock, tray, server, prompts } = await open(t, 'codex');
  await dock
    .locator('input[type=file]')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('note') });
  const attachment = dock.getByText('notes.txt', { exact: true });
  await attachment.waitFor();
  await editor.focus();
  await page.keyboard.insertText('/mcp');
  await editor.press('Tab');
  assert.equal(await tray.count(), 0);
  await page.keyboard.insertText('保留 $au');
  await page.getByRole('option').filter({ hasText: '/home/audit/SKILL.md' }).click();
  const skill = editor.locator('[data-native-chat-skill="$audit"]');
  await skill.waitFor();
  await page.keyboard.insertText('草稿');
  await page.evaluate(() => {
    window.failMcp = true;
  });
  await editor.press('Enter');
  await tray.getByRole('alert').waitFor();
  await page.evaluate(() => {
    window.failMcp = false;
  });
  await tray.getByRole('button', { name: '重试' }).click();
  await server.waitFor();
  await tray.getByRole('button', { name: '关闭' }).click();
  await tray.waitFor({ state: 'detached' });
  assert.deepEqual(await prompts(), []);
  assert.ok(await skill.isVisible());
  assert.ok(await attachment.isVisible());
  await editor.press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  assert.deepEqual(await prompts(), ['保留 $audit 草稿']);
  assert.deepEqual(await page.evaluate(() => window.requests[0].skills), [{ name: 'audit', path: '/home/audit/SKILL.md' }]);
});

test('a live /mcp command does not queue or interrupt a running Pi turn', async (t) => {
  const { page, editor, tray, server, prompts } = await open(t);
  await editor.fill('等待');
  await editor.press('Enter');
  await page.waitForFunction(() => window.finishTurn);
  for (const key of ['Enter', 'ControlOrMeta+Enter']) {
    await editor.fill('/mcp ');
    await editor.press(key);
    await server.waitFor();
    assert.equal(await page.evaluate(() => window.turnSignal.aborted), false);
    assert.deepEqual(await prompts(), ['等待']);
    assert.equal(await page.locator('[data-queued-message-id]').count(), 0);
    await editor.press('Escape');
    await tray.waitFor({ state: 'detached' });
  }
  await page.evaluate(() => window.finishTurn());
  await page.getByText('完成', { exact: true }).waitFor();
  assert.deepEqual(await prompts(), ['等待']);
});

test('editing a queued message to /mcp keeps both the original queue item and the main draft', async (t) => {
  const { page, editor, tray, server, prompts } = await open(t);
  await editor.fill('等待');
  await editor.press('Enter');
  await page.waitForFunction(() => window.finishTurn);
  await editor.fill('原排队消息');
  await editor.press('Enter');
  const queued = page.locator('[data-queued-message-id]');
  await queued.waitFor();
  await editor.fill('主草稿');
  await queued.hover();
  await queued.getByRole('button', { name: '编辑消息' }).click();
  const edit = queued.locator('[data-native-chat-prompt-editor]');
  // Wait for the editor's initial focus-at-end before replacing its selection.
  await queued.locator('[data-native-chat-prompt-editor]:focus').waitFor();
  await edit.press('ControlOrMeta+a');
  await page.keyboard.insertText('/mcp 未保存的修改');
  assert.equal(await edit.innerText(), '/mcp 未保存的修改');
  await edit.press('Enter');
  await server.waitFor();
  assert.equal(await edit.innerText(), '未保存的修改');
  assert.equal(await editor.innerText(), '主草稿');
  await tray.getByRole('button', { name: '关闭' }).click();
  await queued.getByRole('button', { name: '取消' }).click();
  await page.evaluate(() => window.finishTurn());
  await page.waitForFunction(() => window.requests.length === 2);
  assert.deepEqual(await prompts(), ['等待', '原排队消息']);
  assert.equal(await editor.innerText(), '主草稿');
});
