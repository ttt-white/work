import { newTab, paneMenu } from '../support/panes.mjs';
// WebKit exercises the production bundle against an in-memory desktop bridge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

function desktop({ staged, forcePush, branch = 'main' }) {
  localStorage.setItem('work-shell-preferences', JSON.stringify({ rightSidebarTab: 'changes' }));
  localStorage.setItem('work.editor.preferences.v1', JSON.stringify({ inlineBlame: true }));
  const source = 'const first = 1;\nconst second = 2;';
  const project = { path: '/example/project', branch, name: 'project' };
  const changes = forcePush
    ? []
    : [{ path: 'main.ts', status: 'modified', staged, added: 2, removed: 1, reviewVersion: 'file-1' }];
  const workspace = {
    ...project,
    recent: [project],
    files: ['main.ts', 'table.csv'],
    changes,
    branches: [],
    detached: false,
    indexVersion: '1',
  };
  window.commits = [];
  window.mygo = {
    on: () => () => {},
    channel: (listener) => ({ listener }),
    async callWith(method, args) {
      switch (method.replace('AppService.', '')) {
        case 'SelectWorkspace':
        case 'Workspace':
        case 'WorkspaceDetails':
          return workspace;
        case 'Catalog':
          return { models: [], unavailable: [] };
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'SourceControlComparison':
          return {
            head: 'a',
            base: 'main',
            defaultBase: 'main',
            mergeBase: 'a',
            ahead: 1,
            behind: 0,
            entries: [],
            tracked: changes,
          };
        case 'GitRemoteStatus':
          return { version: '1', branch: 'main', upstream: 'origin/main', ahead: 1, behind: 1, rebasedTwins: forcePush };
        case 'ListWorktrees':
          return { repositoryPath: project.path, rootPath: project.path, worktrees: [], branches: [] };
        case 'ListWorkspaceDirectory':
          return workspace.files.map((path) => ({
            path,
            identity: path,
            directory: false,
            symlink: false,
            ignored: false,
            version: '1',
          }));
        case 'ReadEditorDocument':
          if (args.includes('main.ts')) return { kind: 'text', version: '1', content: source };
          return {
            kind: 'text',
            version: '1',
            content: 'key,description\nshort,This description should overflow a single table cell\n',
          };
        case 'ReadEditorBlame':
          return {
            text: source,
            lines: [0, 1],
            commits: ['A', 'B'].map((author) => ({
              author,
              email: author + '@example.test',
              hash: author.repeat(40),
              time: 1760000000,
              subject: 'Update **' + author + '**',
            })),
          };
        case 'TerminalStart':
          return { id: 'test-terminal', title: 'Terminal', command: 'shell' };
        case 'TerminalAttach':
          args[1].listener(btoa('main.ts:1\r\n\x1b]8;;https://example.test/doc\x07Docs\x1b]8;;\x07'));
          return new Promise(() => {});
        case 'ResolveTerminalFiles':
          return args[2].flatMap(({ path }, index) =>
            path === 'main.ts' ? [{ index, target: { root: project.path, path, directory: false } }] : [],
          );
        case 'StageAllChanges':
          window.stagedRequest = args;
          return { ...workspace, indexVersion: '2', changes: changes.map((change) => ({ ...change, staged: true })) };
        case 'CommitChanges':
          window.commits.push(args);
          return { ...workspace, changes: [] };
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        default:
          return [];
      }
    },
  };
}

async function openWorkspace(t, options = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { staged: true, forcePush: false, ...options });
  await page.goto(url);
  const tab = page.locator('[data-activity-item-id="changes"]');
  await tab.waitFor();
  const primary = page.locator('[data-source-control-primary]');
  if (!(await page.locator('[data-source-control-panel]').isVisible())) await tab.click();
  await primary.waitFor();
  return { page, primary, tab };
}

async function expectTitle(locator, expected = null) {
  await locator.hover();
  // A disabled control may inherit its native title from the enclosing span.
  const title = await locator.evaluate((element) => element.closest('[title]')?.title ?? null);
  if (expected instanceof RegExp) assert.match(title, expected);
  else assert.equal(title, expected);
  assert.equal(await locator.page().getByRole('tooltip').count(), 0);
}

async function expectTooltip(locator, expected) {
  const page = locator.page();
  await page.mouse.move(1, 1);
  await page.locator('[data-slot=tooltip-content]').waitFor({ state: 'detached' });
  await locator.hover();
  assert.equal(await locator.evaluate((element) => element.closest('[title]')?.title || null), null);
  const tooltip = page.getByRole('tooltip');
  await tooltip.waitFor({ state: 'attached' });
  assert.equal(await page.locator('[data-slot=tooltip-content]').count(), 1);
  const text = await tooltip.textContent();
  if (expected instanceof RegExp) assert.match(text, expected);
  else assert.equal(text, expected);
  return text;
}

test('staging stays quiet, commit explains missing input and shows the working shortcut', async (t) => {
  const { page, primary } = await openWorkspace(t, { staged: false });
  assert.equal(await primary.textContent(), '全部暂存');
  await expectTitle(primary);
  await primary.click();
  const input = page.getByRole('textbox', { name: '提交信息', exact: true });
  await page.locator('[data-source-control-primary]:disabled').filter({ hasText: '提交' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.stagedRequest), [
    '/example/project',
    true,
    [{ path: 'main.ts', reviewVersion: 'file-1' }],
  ]);
  const wrapper = primary.locator('..');
  const explanation = await expectTooltip(wrapper, /输入提交信息.*(Enter|↵)/);
  assert.equal(await primary.getAttribute('aria-description'), explanation);
  await input.fill('first');
  assert.equal(await primary.isEnabled(), true);
  assert.equal(await primary.getAttribute('aria-description'), await expectTooltip(primary, /提交已暂存.*(Enter|↵)/));
  const more = page.getByRole('button', { name: '更多提交和远程操作' });
  await expectTooltip(more, '更多提交和远程操作');
  await more.click();
  await page.getByRole('menuitem', { name: '获取' }).waitFor();
  await page.keyboard.press('Escape');
  const shortcut = await primary.getAttribute('aria-keyshortcuts');
  assert.equal(
    shortcut,
    (await page.evaluate(() => /Mac|iPhone|iPad/i.test(navigator.platform))) ? 'Meta+Enter' : 'Control+Enter',
  );
  await input.press(shortcut);
  await page.waitForFunction(() => window.commits.length > 0);
  assert.deepEqual(await page.evaluate(() => window.commits), [['/example/project', 'first', '2']]);
});

test('force push risk and navigation shortcuts remain discoverable', async (t) => {
  const { page, primary, tab } = await openWorkspace(t, { forcePush: true });
  await expectTooltip(primary.filter({ hasText: '强制推送' }), /替换仅存在于远程的提交/);
  const toggle = page.getByRole('button', { name: '切换侧边栏', exact: true });
  await expectTooltip(toggle, /切换侧边栏.*B/);
  await expectTooltip(tab, /源代码控制.*G/);
  const back = page.getByRole('button', { name: '后退', exact: true });
  assert.equal(await back.isDisabled(), true);
  await expectTooltip(back, /后退.*(←|-)/);
  assert.deepEqual(await page.evaluate(() => window.commits), []);
});

test('the explorer only reveals a title when clipped and keeps search shortcuts', async (t) => {
  const { page } = await openWorkspace(t);
  await page.locator('[data-left-view="files"]').click();
  const toolbar = page.locator('[data-explorer-toolbar]');
  const title = toolbar.getByText('project', { exact: true });
  await expectTitle(title);
  await expectTooltip(toolbar.getByRole('button', { name: '刷新文件管理器' }), '刷新文件管理器');
  await expectTooltip(toolbar.getByRole('button', { name: '搜索文件' }), /搜索文件.*F/);
  await title.evaluate((element) => {
    element.style.maxWidth = '16px';
    element.setAttribute('aria-describedby', 'existing');
  });
  const clipped = title.and(page.getByTitle('project', { exact: true }));
  await clipped.waitFor();
  await expectTitle(title, 'project');
  assert.equal(await title.getAttribute('aria-describedby'), 'existing');
  await title.evaluate((element) => element.style.removeProperty('max-width'));
  await clipped.waitFor({ state: 'detached' });
  await expectTitle(title);
  assert.equal(await title.getAttribute('aria-describedby'), 'existing');
});

test('source control and status controls keep multiline details and interactive menus', async (t) => {
  const { page } = await openWorkspace(t);
  await expectTitle(page.getByTestId('source-control-branch-line-total'), /^代码构成\n源码新增 2 行，删除 1 行\n测试.*\n已生成/);
  const branchContext = page.getByTestId('source-control-branch-context');
  const branch = branchContext.getByRole('button', { name: '切换分支：main' });
  const status = branchContext.getByTestId('source-control-branch-status-line');
  await status.getByText('↑1', { exact: true }).waitFor();
  const [branchBox, statusBox] = await Promise.all([branch.boundingBox(), status.boundingBox()]);
  assert.ok(branchBox && statusBox);
  assert.ok(Math.abs(branchBox.y + branchBox.height / 2 - statusBox.y - statusBox.height / 2) <= 3);
  const branchBoxEnd = branchBox.x + branchBox.width;
  assert.ok(statusBox.x - branchBoxEnd > 24);
  await page.mouse.click((branchBoxEnd + statusBox.x) / 2, branchBox.y + branchBox.height / 2);
  assert.equal(await branch.getAttribute('aria-expanded'), 'false');
  await branch.click();
  const search = page.getByPlaceholder('搜索分支');
  await search.waitFor();
  await page.keyboard.press('Escape');
  await search.waitFor({ state: 'hidden' });
  const awake = page.locator('[data-awake-trigger]');
  await expectTooltip(awake, /保持电脑唤醒/);
  await awake.click();
  await page.locator('[data-awake-menu]').waitFor();
  await page.keyboard.press('Escape');
  await expectTooltip(page.locator('[data-ports-trigger]'), /工作区端口/);
  await expectTooltip(page.locator('[data-resource-manager-trigger]'), /终端.*智能体对话/);
});

test('long branch names truncate without covering the counts or dropdown arrow', async (t) => {
  const branch = 'feat/' + 'long-branch-'.repeat(10);
  const { page } = await openWorkspace(t, { branch });
  const header = page.getByTestId('source-control-branch-context');
  const trigger = header.getByRole('button', { name: '切换分支：' + branch });
  const status = header.getByTestId('source-control-branch-status-line');
  await status.getByText('↑1').waitFor();
  await trigger.getByTitle(branch).waitFor();
  const arrow = await trigger.locator('svg').last().boundingBox();
  const counts = await status.boundingBox();
  assert.ok(arrow && counts && arrow.x + arrow.width < counts.x);
  assert.ok(await header.evaluate((el) => el.scrollWidth <= el.clientWidth));
});

test('clipped grid values can still be selected and edited with the keyboard', async (t) => {
  const { page } = await openWorkspace(t);
  await page.locator('[data-left-view="files"]').click();
  await page.locator('[data-tree-file="table.csv"]').click();
  const grid = page.getByRole('grid', { name: '数据表格' });
  await expectTitle(grid.getByText('short'));
  const cell = grid.getByRole('gridcell', { name: /This description/ });
  const text = 'This description should overflow a single table cell';
  await expectTitle(cell.getByTitle(text), text);
  await cell.click();
  assert.equal(await cell.getAttribute('aria-selected'), 'true');
  await page.keyboard.press('F2');
  const editor = grid.getByRole('textbox', { name: '编辑单元格' });
  assert.match(await editor.inputValue(), /^This description/);
  await editor.press('Escape');
  await editor.waitFor({ state: 'hidden' });
});

test('keyboard focus keeps the disabled explanation accessible and the enabled action has no title', async (t) => {
  const { page, primary } = await openWorkspace(t);
  const input = page.getByRole('textbox', { name: '提交信息', exact: true });
  const wrapper = primary.locator('..');
  await input.focus();
  await page.keyboard.press('Tab');
  if (!(await wrapper.evaluate((el) => el === document.activeElement))) await page.keyboard.press('Tab');
  assert.equal(await wrapper.evaluate((el) => el === document.activeElement), true);
  await page.getByRole('tooltip').waitFor({ state: 'attached' });
  assert.match(await page.getByRole('tooltip').textContent(), /输入提交信息/);
  assert.equal(await wrapper.getAttribute('aria-describedby'), await page.getByRole('tooltip').getAttribute('id'));
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('tooltip').count(), 0);
  await input.fill('keyboard');
  assert.equal(await wrapper.getAttribute('tabindex'), null);
  await primary.focus();
  assert.equal(await wrapper.getAttribute('title'), null);
  await primary.click();
  await page.waitForFunction(() => window.commits.length > 0);
  assert.deepEqual(await page.evaluate(() => window.commits), [['/example/project', 'keyboard', '1']]);
});

test('chat header tooltips explain actions and keep the settings menu and send states accessible', async (t) => {
  const { page } = await openWorkspace(t);
  const trigger = page.getByRole('button', { name: '窗格操作', exact: true });
  await expectTooltip(trigger, '更多');
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/i.test(navigator.platform));
  const menu = await paneMenu(page);
  const newChat = menu.getByRole('menuitem', { name: /新建聊天/ });
  if (mac) assert.match(await newChat.innerText(), /⌘⌥T/);
  await menu.getByRole('menuitem', { name: '在终端中继续' }).waitFor();
  await menu.getByRole('menuitem', { name: '聊天设置' }).hover();
  await page.locator('[data-native-chat-settings-menu]').waitFor();
  await page.keyboard.press('ArrowLeft');
  await menu.getByRole('menuitem', { name: '分屏' }).press('ArrowRight');
  const split = page.getByRole('menuitem', { name: /向右拆分/ });
  assert.ok((await split.innerText()).includes(mac ? '⌘D' : 'Ctrl+Shift+D'));
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await page.locator('[data-native-chat-prompt-editor]').first().focus();
  const send = page.getByRole('button', { name: '发送', exact: true });
  assert.equal(await send.isDisabled(), true);
  await expectTooltip(send, /未发现可用模型/);
});

test('chat header distinguishes handoff and new chat, including keyboard hints', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { staged: false, forcePush: false });
  await page.addInitScript(() => {
    const messages = [{ id: 'm1', role: 'user', markdown: '检查工作区', timestamp: Date.now() }];
    localStorage.setItem(
      'work:conversations:v1',
      JSON.stringify({
        workspacePath: '/example/project',
        activeTabId: 'tab0',
        tabs: [{ id: 'tab0', activeAgent: 'codex', sourceSessionId: 'codex:thread', messages }],
      }),
    );
  });
  await page.goto(url);
  const menu = await paneMenu(page);
  const handoff = menu.getByRole('menuitem', { name: '交接给智能体' });
  await handoff.waitFor();
  await menu.getByRole('menuitem', { name: '在终端中继续' }).waitFor();
  const newChat = menu.getByRole('menuitem', { name: /新建聊天/ });
  assert.notEqual(await handoff.locator('svg').innerHTML(), await newChat.locator('svg').innerHTML());
  await page.mouse.move(0, 0);
  await handoff.focus();
  const items = await menu.locator('[role^=menuitem]').count();
  for (let n = 0; n < items && !(await newChat.evaluate((el) => el === document.activeElement)); n++) {
    const previous = await page.evaluateHandle(() => document.activeElement);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((el) => document.activeElement !== el, previous);
    await previous.dispose();
  }
  assert.equal(await newChat.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press('Escape');
  await page.locator('[aria-label="窗格操作"]:focus').waitFor();
});

test('context usage hides the hover hint when opening details and recovers on the next hover', async (t) => {
  const { page } = await openWorkspace(t);
  const usage = page.locator('[data-native-chat-context-usage]:visible');
  await expectTooltip(usage, /上下文.*已用.*%/);
  assert.equal(await usage.getAttribute('aria-expanded'), 'false');
  const details = page.getByRole('dialog', { name: /^上下文/ });
  assert.equal(await details.count(), 0);
  await usage.click();
  await details.waitFor();
  assert.equal(await page.getByRole('tooltip').count(), 0);
  assert.equal(await usage.getAttribute('aria-expanded'), 'true');
  assert.equal(await usage.getAttribute('title'), null);
  await page.keyboard.press('Escape');
  await details.waitFor({ state: 'hidden' });
  assert.equal(await usage.getAttribute('aria-expanded'), 'false');
  await expectTooltip(usage, await usage.getAttribute('aria-label'));
});

test('inline and status bar blame show plain text for the active line', async (t) => {
  const { page } = await openWorkspace(t);
  await page.locator('[data-left-view="files"]').click();
  await page.locator('[data-tree-file="main.ts"]').click();
  const inline = page.locator('.work-inline-blame');
  const status = page.locator('[data-line-attribution]');
  await expectTitle(inline, /^A <A@example\.test>\n.*AAAAAAAA\nUpdate \*\*A\*\*$/);
  await expectTitle(status, /Update \*\*A\*\*\n点击打开该提交$/);
  await page.locator('.monaco-editor textarea').first().press('ArrowDown');
  await expectTitle(inline.filter({ hasText: 'B' }), /^B <B@example\.test>\n.*BBBBBBBB\nUpdate \*\*B\*\*$/);
  await expectTitle(status, /Update \*\*B\*\*\n点击打开该提交$/);
});

test('terminal titles follow file links and explicit links and clear on leave', async (t) => {
  const { page } = await openWorkspace(t);
  await newTab(page);
  await page.getByRole('button', { name: '新建终端', exact: true }).click();
  const terminal = page.locator('.xterm');
  // xterm handles the mouse on its screen, above the rendered text spans.
  const hoverLink = async (label) => {
    const text = terminal.locator('.xterm-rows').getByText(label).first();
    await text.waitFor();
    const { x, y, width, height } = await text.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
  };
  await hoverLink('main.ts:1');
  await page.locator('.xterm[data-terminal-file-link="main.ts"]').waitFor();
  assert.match(await terminal.getAttribute('title'), /单击查看操作.*Shift.*默认应用打开/);
  await hoverLink('Docs');
  await page.locator('.xterm[data-terminal-osc-link]').waitFor();
  assert.equal(await terminal.getAttribute('title'), 'https://example.test/doc');
  await page.locator('[data-left-view="files"]').hover();
  assert.equal(await terminal.getAttribute('title'), null);
});
