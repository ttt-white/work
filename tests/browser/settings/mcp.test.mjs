import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { splitPane } from '../support/panes.mjs';

async function open(t, agent = 'pi', theme = 'light') {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', theme, agent });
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

async function openSkillsMcpSettings(t, theme = 'light') {
  const { page } = await open(t, 'pi', theme);
  await page.locator('[data-app-rail-item="account"]').click();
  await page.locator('[data-settings-nav="skills-mcp"]').click();
  const settings = page.locator('[data-settings-page]');
  const mcp = settings.getByRole('tab', { name: 'MCP' });
  const skills = settings.getByRole('tab', { name: '技能' });
  const server = settings.getByRole('tabpanel', { name: 'MCP' }).getByText('context7');
  const search = settings.getByRole('searchbox', { name: '搜索技能与命令' });
  await server.waitFor();
  return { page, settings, mcp, skills, server, search };
}

async function openRefreshableCatalogs(t) {
  const { page } = await open(t);
  await page.evaluate(() => {
    const previous = window.mygo.callWith;
    window.holdCatalogReads = false;
    window.failCatalogReads = false;
    window.catalogGeneration = 0;
    window.heldCatalogReads = [];
    window.catalogWrites = [];
    const catalog = (agent, generation) => ({
      agent,
      reportsStatus: false,
      configPath: '/audit/' + agent + '/mcp.json',
      servers: Array.from({ length: 40 }, (_, i) => ({
        name: agent + '-server-' + i,
        source: 'user',
        enabled: true,
        canToggle: true,
        status: 'unreported',
        transport: 'stdio',
        configPath: '/audit/' + agent + '/mcp.json',
        description: 'generation-' + generation,
      })),
    });
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'AppService.ToggleMcpServer') {
        window.catalogWrites.push(args);
        const result = catalog(args[1], window.catalogGeneration);
        result.servers.find((server) => server.name === args[2]).enabled = args[3];
        return result;
      }
      if (method === 'AppService.McpServers' || method === 'AppService.SlashCommands') {
        const agent = args[method === 'AppService.McpServers' ? 1 : 0];
        const generation = window.catalogGeneration;
        if (window.holdCatalogReads)
          await new Promise((resolve) => window.heldCatalogReads.push({ method, agent, signal: options?.signal, resolve }));
        if (window.failCatalogReads) throw new Error('扫描暂时失败');
        return method === 'AppService.McpServers'
          ? catalog(agent, generation)
          : {
              agent,
              commands: [],
              skills: Array.from({ length: 40 }, (_, i) => ({
                name: agent + '-audit-skill-' + i,
                scope: 'repo',
                reported: true,
                description: 'generation-' + generation,
                path: '/skills/' + agent + '-' + i + '/SKILL.md',
              })),
            };
      }
      return previous(method, args, options);
    };
  });
  await page.locator('[data-app-rail-item=account]').click();
  await page.locator('[data-settings-nav=skills-mcp]').click();
  const settings = page.locator('[data-settings-page]');
  const mcp = settings.getByRole('region', { name: 'MCP 服务器列表' });
  const skills = settings.getByRole('region', { name: '技能与命令列表' });
  const refresh = settings.getByRole('button', { name: '重新扫描' });
  await mcp.getByText('pi-server-39', { exact: true }).waitFor();
  await refresh.waitFor({ state: 'visible' });
  return { page, settings, mcp, skills, refresh };
}

test('同一智能体重新扫描保留 MCP 列表和滚动，失败后只读并可重试', async (t) => {
  const { page, settings, mcp, refresh } = await openRefreshableCatalogs(t);
  await mcp.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const before = await mcp.evaluate((el) => ({
    top: el.scrollTop,
    height: el.clientHeight,
    count: el.querySelectorAll('[role=switch]').length,
  }));
  assert.ok(before.top > 0);
  await page.evaluate(() => (window.holdCatalogReads = true));
  await refresh.click();
  await page.waitForFunction(() => window.heldCatalogReads.length === 2);
  assert.deepEqual(
    await mcp.evaluate((el) => ({
      top: el.scrollTop,
      height: el.clientHeight,
      count: el.querySelectorAll('[role=switch]').length,
    })),
    before,
  );
  assert.equal(await refresh.isDisabled(), true);
  assert.equal(await mcp.getByRole('switch').evaluateAll((rows) => rows.every((row) => row.disabled)), true);
  await mcp
    .getByRole('switch')
    .first()
    .evaluate((el) => el.click());
  assert.deepEqual(await page.evaluate(() => window.catalogWrites), []);
  await page.evaluate(() => {
    window.failCatalogReads = true;
    window.heldCatalogReads.splice(0).forEach((read) => read.resolve());
  });
  await mcp.getByRole('alert').filter({ hasText: '显示上次读取的配置' }).waitFor();
  assert.equal(await mcp.getByRole('switch').count(), 40);
  assert.equal(await mcp.getByRole('switch').evaluateAll((rows) => rows.every((row) => row.disabled)), true);
  await page.evaluate(() => {
    window.holdCatalogReads = false;
    window.failCatalogReads = false;
  });
  await refresh.click();
  await page.waitForFunction(() => !document.querySelector('[aria-label="切换 pi-server-0"]').disabled);
  assert.equal(await mcp.getByRole('alert').count(), 0);
  await mcp.getByRole('switch', { name: '切换 pi-server-0', exact: true }).click();
  await page.waitForFunction(() => window.catalogWrites.length === 1);
  assert.deepEqual(await page.evaluate(() => window.catalogWrites[0]), ['/alpha', 'pi', 'pi-server-0', false]);
  assert.equal(await settings.getByRole('radio', { name: 'Pi', exact: true }).isChecked(), true);
});

test('同一智能体重新扫描保留技能列表和滚动，失败保留结果且重试更新目录', async (t) => {
  const { page, settings, skills, refresh } = await openRefreshableCatalogs(t);
  await settings.getByRole('tab', { name: '技能', exact: true }).click();
  await skills.getByText('/skill:pi-audit-skill-0', { exact: true }).waitFor();
  await skills.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const before = await skills.evaluate((el) => ({ top: el.scrollTop, height: el.clientHeight, text: el.innerText }));
  assert.ok(before.top > 0);
  await page.evaluate(() => (window.holdCatalogReads = true));
  await refresh.click();
  await page.waitForFunction(() => window.heldCatalogReads.length === 2);
  assert.deepEqual(await skills.evaluate((el) => ({ top: el.scrollTop, height: el.clientHeight, text: el.innerText })), before);
  await page.evaluate(() => {
    window.failCatalogReads = true;
    window.heldCatalogReads.splice(0).forEach((read) => read.resolve());
  });
  await skills.getByRole('alert').filter({ hasText: '显示上次扫描的技能与命令' }).waitFor();
  assert.equal(await skills.getByText('/skill:pi-audit-skill-0', { exact: true }).count(), 1);
  await page.evaluate(() => {
    window.holdCatalogReads = false;
    window.failCatalogReads = false;
    window.catalogGeneration = 1;
  });
  await refresh.click();
  await skills.getByText('generation-1', { exact: true }).first().waitFor();
  assert.equal(await skills.getByRole('alert').count(), 0);
  assert.equal(await skills.getByText('generation-0', { exact: true }).count(), 0);
});

test('切换智能体立即隐藏旧目录，迟到扫描不能覆盖新目录', async (t) => {
  const { page, settings, mcp, refresh } = await openRefreshableCatalogs(t);
  await page.evaluate(() => (window.holdCatalogReads = true));
  await refresh.click();
  await page.waitForFunction(() => window.heldCatalogReads.length === 2);
  await settings.getByRole('radio', { name: 'Codex', exact: true }).click();
  await page.waitForFunction(() => window.heldCatalogReads.length === 4);
  assert.equal(await mcp.getByText('pi-server-0', { exact: true }).count(), 0);
  assert.equal(await mcp.getByText('codex-server-0', { exact: true }).count(), 0);
  assert.equal(
    await page.evaluate(() => window.heldCatalogReads.filter((read) => read.agent === 'pi').every((read) => read.signal.aborted)),
    true,
  );
  await page.evaluate(() => window.heldCatalogReads.filter((read) => read.agent === 'codex').forEach((read) => read.resolve()));
  await mcp.getByText('codex-server-0', { exact: true }).waitFor();
  await page.evaluate(() => window.heldCatalogReads.filter((read) => read.agent === 'pi').forEach((read) => read.resolve()));
  await page.waitForFunction(
    () => document.querySelector('[data-settings-page] [aria-busy]')?.getAttribute('aria-busy') === 'false',
  );
  assert.equal(await mcp.getByText('pi-server-0', { exact: true }).count(), 0);
  await settings.getByRole('tab', { name: '技能', exact: true }).click();
  const list = settings.getByRole('region', { name: '技能与命令列表' });
  await list.getByText(/codex-audit-skill-0/).waitFor();
  assert.equal(await list.getByText(/pi-audit-skill-0/).count(), 0);
});

test('聊天 MCP 面板收到共享变更和重试时保留列表及滚动，旧配置不能写入', async (t) => {
  const { page } = await openRefreshableCatalogs(t);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1600, height: 900 });
  const firstGroup = await page.locator('[data-tab-group-id][data-active-group]').getAttribute('data-tab-group-id');
  const editor = page.locator('[data-native-chat-prompt-editor]:visible').first();
  await editor.fill('/mcp');
  await editor.press('Enter');
  const tray = page.locator('[data-tab-group-id="' + firstGroup + '"] [data-native-chat-mcp-tray]');
  await tray.getByText('pi-server-39', { exact: true }).waitFor();
  const list = tray.locator('.scrollbar-sleek');
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const top = await list.evaluate((el) => el.scrollTop);
  assert.ok(top > 0);
  await splitPane(page);
  await page
    .locator('[data-split-pane-landing]')
    .getByRole('option', { name: /新建 Pi 智能体/ })
    .click();
  const other = page.locator('[data-tab-group-id][data-active-group]');
  const otherEditor = other.locator('[data-native-chat-prompt-editor]');
  await otherEditor.fill('/mcp');
  await otherEditor.press('Enter');
  await other.locator('[data-native-chat-mcp-tray]').getByText('pi-server-0', { exact: true }).waitFor();
  await page.evaluate(() => (window.holdCatalogReads = true));
  await other.getByRole('switch', { name: '启用 pi-server-0', exact: true }).click();
  await page.waitForFunction(() => window.heldCatalogReads.some((read) => read.method === 'AppService.McpServers'));
  await tray.waitFor({ state: 'visible' });
  assert.equal(await tray.getByRole('switch').count(), 40);
  assert.equal(await list.evaluate((el) => el.scrollTop), top);
  assert.equal(await tray.getByRole('switch').evaluateAll((rows) => rows.every((row) => row.disabled)), true);
  assert.equal(await tray.getByRole('region', { name: 'MCP 服务器' }).getAttribute('aria-busy'), 'true');
  await page.evaluate(() => {
    window.failCatalogReads = true;
    window.heldCatalogReads.splice(0).forEach((read) => read.resolve());
  });
  await tray.getByRole('alert').filter({ hasText: '显示上次读取的配置' }).waitFor();
  assert.equal(await tray.getByRole('switch').count(), 40);
  assert.equal(await tray.getByRole('switch').evaluateAll((rows) => rows.every((row) => row.disabled)), true);
  await page.evaluate(() => (window.failCatalogReads = false));
  await tray.getByRole('button', { name: '重试', exact: true }).click();
  await page.waitForFunction(() => window.heldCatalogReads.length > 0);
  assert.equal(await tray.getByRole('switch').count(), 40);
  assert.equal(await list.evaluate((el) => el.scrollTop), top);
  await page.evaluate(() => {
    window.holdCatalogReads = false;
    window.heldCatalogReads.splice(0).forEach((read) => read.resolve());
  });
  await page.waitForFunction(() => !document.querySelector('[data-native-chat-mcp-tray] [role=switch]').disabled);
  assert.equal(await tray.getByRole('alert').count(), 0);
  assert.equal(await page.evaluate(() => window.catalogWrites.length), 1);
});

test('技能与 MCP 分页显示，切换时保留搜索并共用所选智能体', async (t) => {
  const { page, settings, mcp, skills, server, search } = await openSkillsMcpSettings(t);
  assert.equal(await search.isVisible(), false);
  await mcp.press('ArrowRight');
  await search.fill('audit');
  await settings.getByText('/skill:audit', { exact: true }).first().waitFor();
  assert.equal(await server.isVisible(), false);
  await mcp.click();
  await server.waitFor();
  await skills.click();
  assert.equal(await search.inputValue(), 'audit');
  assert.deepEqual(await page.evaluate(() => window.mcpReads), [['/alpha', 'pi']]);
  await search.press('Escape');
  assert.equal(await search.inputValue(), '');
  await settings.getByRole('radio', { name: 'Codex' }).click();
  assert.equal(await skills.getAttribute('aria-selected'), 'true');
  await mcp.click();
  await server.waitFor();
  assert.deepEqual(await page.evaluate(() => window.mcpReads.at(-1)), ['/alpha', 'codex']);
});

test('技能列表随窗口高度伸缩，滚动时标题、工具栏和搜索框保持原位', async (t) => {
  const { page, settings, skills, search } = await openSkillsMcpSettings(t);
  await skills.click();
  const list = settings.getByRole('region', { name: '技能与命令列表' });
  await list.getByText('/skill:audit', { exact: true }).first().waitFor();
  const controls = [
    settings.getByRole('heading', { level: 1 }),
    skills,
    settings.getByRole('radio', { name: 'Codex' }),
    settings.getByRole('button', { name: '重新扫描' }),
    settings.getByRole('heading', { level: 3 }),
    search,
  ];
  const positions = () => Promise.all(controls.map((el) => el.boundingBox()));
  await page.setViewportSize({ width: 480, height: 360 });
  const narrow = await list.evaluate((el) => ({
    height: el.clientHeight,
    bottom: el.getBoundingClientRect().bottom,
    viewport: window.innerHeight,
  }));
  assert.ok(narrow.height > 0 && narrow.bottom <= narrow.viewport, JSON.stringify(narrow));
  await page.setViewportSize({ width: 650, height: 520 });
  const before = await positions();
  const height = await list.evaluate((el) => el.clientHeight);
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  assert.ok(await list.evaluate((el) => el.scrollTop > 0));
  assert.deepEqual(await positions(), before);
  await page.setViewportSize({ width: 650, height: 680 });
  const expandedHeight = await list.evaluate((el) => el.clientHeight);
  assert.equal(expandedHeight, height + 160);
  assert.deepEqual(await positions(), before);
  await page.keyboard.press('ControlOrMeta+f');
  assert.ok(
    await search.evaluate((input) => {
      const { x, y, width, height } = input.getBoundingClientRect();
      return input === document.activeElement && input === document.elementFromPoint(x + width / 2, y + height / 2);
    }),
  );
  await search.fill('audit');
  assert.equal(await list.evaluate((el) => el.scrollTop), 0);
  // Compare filtering at the same viewport, after the preceding height increase.
  assert.ok((await list.evaluate((el) => el.clientHeight)) < expandedHeight);
});

test('低高度技能设置可通过键盘访问全部智能体，双外观与 200% 文字不挤没列表', async (t) => {
  for (const theme of ['light', 'dark']) {
    const { page, settings, skills, search } = await openSkillsMcpSettings(t, theme);
    await skills.click();
    await page.setViewportSize({ width: 480, height: 360 });
    const list = settings.getByRole('region', { name: '技能与命令列表' });
    const group = settings.getByRole('radiogroup', { name: '选择智能体' });
    const radios = group.getByRole('radio');
    const count = await radios.count();
    assert.ok(count > 2);
    const labelsFit = async () => {
      assert.equal(await group.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      assert.equal(
        await radios.evaluateAll((items) =>
          items.every((item) => item.scrollWidth <= item.clientWidth && item.title === item.textContent.trim()),
        ),
        true,
      );
    };
    const focused = async (index) => {
      // Radix roving focus moves on a queued task rather than inside the keydown handler.
      await page.waitForFunction((index) => {
        const group = document.querySelector('[role=radiogroup][aria-label=选择智能体]');
        const radio = group?.querySelectorAll('[role=radio]')[index];
        if (!radio || radio !== document.activeElement) return false;
        const parent = group.getBoundingClientRect();
        const rect = radio.getBoundingClientRect();
        return rect.top >= parent.top - 1 && rect.bottom <= parent.bottom + 1;
      }, index);
    };
    const traverse = async () => {
      await radios.first().focus();
      await focused(0);
      for (let index = 1; index < count; index++) {
        await page.keyboard.press('ArrowRight');
        await focused(index);
      }
      await page.keyboard.press('ArrowLeft');
      await focused(count - 2);
      await page.keyboard.press('End');
      await focused(count - 1);
      await page.keyboard.press('Home');
      await focused(0);
    };
    await traverse();
    await labelsFit();
    const fit = () => list.evaluate((el) => el.clientHeight > 0 && el.getBoundingClientRect().bottom <= innerHeight);
    assert.equal(await fit(), true);
    if (process.env.WORK_UI_INTERACTION_SCREENSHOTS) {
      await mkdir(process.env.WORK_UI_INTERACTION_SCREENSHOTS, { recursive: true });
      await page.screenshot({
        path: join(
          process.env.WORK_UI_INTERACTION_SCREENSHOTS,
          'mcp-short-' + (process.env.WORK_PREVIEW_BROWSER || 'webkit') + '-' + theme + '.png',
        ),
      });
    }
    await page.setViewportSize({ width: 650, height: 680 });
    const normalFontSize = await search.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    const largeFontSize = await search.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    assert.ok(largeFontSize >= normalFontSize * 2 - 0.1, JSON.stringify({ normalFontSize, largeFontSize }));
    await traverse();
    await labelsFit();
    await search.focus();
    assert.equal(await search.evaluate((el) => el === document.activeElement), true);
    assert.equal(
      await search.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          el === document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        );
      }),
      true,
    );
    assert.equal(await fit(), true);
    assert.equal(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    if (process.env.WORK_UI_INTERACTION_SCREENSHOTS) {
      await page.screenshot({
        path: join(
          process.env.WORK_UI_INTERACTION_SCREENSHOTS,
          'mcp-large-text-' + (process.env.WORK_PREVIEW_BROWSER || 'webkit') + '-' + theme + '.png',
        ),
      });
    }
    t.diagnostic(
      theme +
        ' 480×360 及 650×680 / 200% 列表可见（放大后 ' +
        (await list.evaluate((el) => el.clientHeight)) +
        'px），全部 ' +
        count +
        ' 项可方向键聚焦并自动滚入可视区，名称无横向溢出',
    );
  }
});

test('从聊天管理 MCP 服务器时直接打开对应智能体的 MCP 页', async (t) => {
  const { page, editor, tray } = await open(t, 'codex');
  await editor.fill('/mcp');
  await editor.press('Enter');
  await tray.getByRole('button', { name: '管理 MCP 服务器' }).click();
  const settings = page.locator('[data-settings-page]');
  await settings.getByRole('tabpanel', { name: 'MCP' }).getByText('context7').waitFor();
  assert.ok(await settings.getByRole('radio', { name: 'Codex' }).isChecked());
  assert.deepEqual(await page.evaluate(() => window.mcpReads.at(-1)), ['/alpha', 'codex']);
});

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
