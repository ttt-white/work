import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

// Run against the built desktop bundle, with in-memory listings and logs only.
function fixture({ preferences, empty, theme, depth = 1000, sparse, history = [], total = 1000 }) {
  const key = 'work-shell-preferences';
  const saved = localStorage.getItem(key);
  if (!sessionStorage.getItem('started')) {
    localStorage.setItem(key, JSON.stringify({ theme, defaultAgent: 'codex', ...preferences }));
    sessionStorage.setItem('started', '1');
  } else localStorage.setItem(key, sessionStorage.getItem('reload-layout') ?? saved);
  localStorage.setItem('work:ai-vault-view:v1', JSON.stringify({ depth }));
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  const base = window.mygo.callWith;
  const title = '检查很长的文件名称和会话标题能否完整地在历史列表中显示'.repeat(3);
  const rows = Array.from({ length: total }, (_, i) => ({
    id: 'codex:' + i,
    agent: i % 2 ? 'claude' : 'codex',
    title: i === 0 ? title : '历史会话 ' + i,
    firstPrompt: '第一条问题 ' + i,
    preview: '最后一条消息 ' + i + ' ' + title,
    previewRole: 'assistant',
    messages: [
      { role: 'user', text: '第一条问题 ' + i },
      { role: 'assistant', text: '已完成 ' + i },
    ],
    messageCount: 30 + i,
    model: 'long-model-name-' + i,
    projectPath: '/alpha',
    projectName: 'alpha',
    filePath: '/alpha/' + i + '.jsonl',
    createdAt: Date.now() - i * 600000 - 300000,
    updatedAt: Date.now() - i * 600000,
  }));
  history.forEach((entry, i) => Object.assign(rows[i], entry));
  const files = Array.from({ length: 3000 }, (_, i) => 'src/item-' + String(i).padStart(4, '0') + '.ts');
  files.push('src/' + title + '.ts');
  window.listed = [];
  window.edits = [];
  window.terminalStarts = 0;
  window.terminalWrites = [];
  window.mygo.callWith = async (method, args, ...rest) => {
    switch (method.replace('AppService.', '')) {
      case 'SelectWorkspace':
      case 'Workspace':
      case 'WorkspaceDetails': {
        if (empty) return { path: '', recent: [], branch: '', branches: [], changes: [], files: [], detached: false };
        return { ...(await base(method, args, ...rest)), files, ...(sparse && { isSparse: true, sparseDirectories: ['src'] }) };
      }
      case 'SessionHistoryDepth':
      case 'CachedSessionHistory':
        return rows.slice(0, Number(args[0]) || 1000);
      case 'ListWorkspaceDirectory': {
        window.listed.push(args.slice(0, 2));
        const dir = args[1];
        const listing = dir ? files.filter((path) => path.startsWith(dir + '/')) : ['docs', 'src'];
        return listing.map((path) => ({ path, directory: !dir, identity: path, ignored: false, symlink: false, version: '1' }));
      }
      case 'ListExplorerFiles':
        return { paths: files, ignored: [], truncated: false };
      case 'Chat':
        args[1].listener({ delta: '[关联目录](/work/chat-scratch/0123456789abcdef0123456789abcdef/output)' });
        return { usage: { tokens: 20, window: 32000 } };
      case 'ResolveConversationItem':
        return { path: 'output', root: '/work/chat-scratch/0123456789abcdef0123456789abcdef', directory: true };
      case 'ListConversationDirectory':
        return [
          { path: args[1] + '/build', directory: true, identity: 'linked-output', ignored: false, symlink: false, version: '1' },
        ];
      case 'TerminalStart':
        return { id: 'terminal-' + ++window.terminalStarts, title: 'Terminal', command: 'shell' };
      case 'TerminalAttach':
        args[1].listener(btoa('Work terminal ready\r\nprompt> '));
        return new Promise(() => {});
      case 'TerminalWrite':
        window.terminalWrites.push(args);
        return;
      case 'ReadEditorDocument':
        return { kind: 'text', version: '1', content: 'const message = 1;\n' };
      case 'EditWorkspaceItem': {
        const op = args[1];
        window.edits.push(op);
        if (op.kind === 'move') files[files.indexOf(op.path)] = op.target;
        return { path: op.target ?? op.path, version: '1' };
      }
      default:
        return base(method, args, ...rest);
    }
  };
}

async function open(t, options = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content: '(' + desktop + ")({theme:'light',agent:'codex'}); (" + fixture + ')(' + JSON.stringify(options) + ');',
  });
  await page.goto(url);
  if (!options.empty) await page.locator('[data-native-chat-prompt-editor]').first().waitFor();
  return page;
}
const tab = (page, name) => page.locator('[data-activity-item-id="' + name + '"]');
const left = (page, name) => page.locator('[data-left-view="' + name + '"]');
const side = (page, name) => page.locator('[data-explorer-side="' + name + '"]');
const tick = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));

for (const theme of ['light', 'dark']) {
  test(theme + ' default files and 1000 virtualized history rows at 1280×800', async (t) => {
    const page = await open(t, { theme });
    await side(page, 'left').locator('[data-tree-dir="src"]').waitFor();
    const first = page.locator('[data-vault-session="codex:0"]');
    await first.waitFor();
    await page.getByText('1000 个会话', { exact: true }).waitFor();
    await tick(page);
    const stats = await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const panel = rect('[data-ai-vault-panel]');
      const list = rect('.orca-vault-body');
      const rows = Array.from(document.querySelectorAll('[data-vault-session]'), (row) => row.getBoundingClientRect());
      return {
        width: window.innerWidth,
        height: window.innerHeight,
        controls: list.top - panel.top,
        group: rect('.orca-vault-group-header').height,
        session: rows[0].height,
        complete: rows.filter((r) => r.top >= list.top && r.bottom <= list.bottom).length,
        mounted: rows.length,
        file: rect('[data-tree-dir="src"]').height,
      };
    });
    t.diagnostic(JSON.stringify(stats));
    assert.equal(stats.file, 26);
    assert.ok(stats.controls <= 112 && stats.group >= 26 && stats.group <= 28);
    assert.ok(stats.session >= 64 && stats.session <= 72 && stats.complete >= 8 && stats.mounted < 50);
    await first.locator('.orca-vault-row-hit').click();
    assert.equal(await first.getAttribute('data-vault-highlighted'), 'true');
    assert.equal((await first.boundingBox()).height, stats.session);
    assert.equal(await first.locator('[aria-expanded]:not([aria-haspopup])').count(), 0);
    assert.equal(await page.locator('.orca-vault-group-header button').count(), 0);
    await page.locator('.orca-vault-body').evaluate((node) => (node.scrollTop = node.scrollHeight));
    await page.locator('[data-vault-session="codex:999"]').waitFor();
    const controls = page.locator('[data-vault-controls]');
    assert.equal(await controls.getByRole('button', { name: /个会话|来源统计/ }).count(), 0);
    await controls.getByRole('button', { name: '筛选会话' }).click();
    const codex = page.getByRole('menuitemcheckbox', { name: 'Codex', exact: true });
    assert.equal(await codex.getAttribute('aria-description'), '500 个会话');
    await page.getByRole('menuitem', { name: '清除', exact: true }).click();
    await codex.click();
    await page.keyboard.press('Escape');
    await controls.getByText('500 / 1000 个会话', { exact: true }).click();
    assert.equal(await page.locator('[data-slot=popover-content], [role=menu]').count(), 0);
    await controls.getByRole('button', { name: '筛选会话' }).click();
    assert.equal(await codex.getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByRole('menuitemcheckbox', { name: 'Claude', exact: true }).getAttribute('aria-checked'), 'false');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /排序方式/ }).click();
    await page.getByRole('menuitemradio', { name: '最早更新' }).click();
    await page.locator('[data-vault-session="codex:998"]').waitFor();
    await page.getByLabel('搜索会话', { exact: true }).fill('历史会话 612');
    await page.getByText('1 条结果').waitFor();
    const row = page.locator('[data-vault-session="codex:612"]');
    await row.locator('.orca-vault-row-hit').press('Shift+F10');
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
    await row.waitFor();
    assert.ok(await row.evaluate((node) => node.contains(document.activeElement)));
  });
}

test('history counts respect search and empty rows without replacing the selected agents', async (t) => {
  const history = Array.from({ length: 27 }, (_, i) => {
    const agent = i < 3 ? 'codex' : 'pi';
    return { id: agent + ':' + i, agent, title: i < 5 ? '同步项目 ' + i : '其他会话 ' + i, messageCount: i === 4 ? 0 : 2 };
  });
  const page = await open(t, { history, total: history.length, preferences: { rightSidebarWidth: 220 } });
  const controls = page.locator('[data-vault-controls]');
  const filter = controls.getByRole('button', { name: '筛选会话' });
  const option = (name) => page.getByRole('menuitemcheckbox', { name, exact: true });
  await filter.click();
  await page.getByRole('menuitem', { name: '清除', exact: true }).click();
  await option('Codex').click();
  await page.keyboard.press('Escape');
  await controls.getByText('3 / 27 个会话', { exact: true }).click();
  assert.equal(await page.locator('[data-slot=popover-content], [role=menu]').count(), 0);
  await filter.click();
  assert.equal(await option('Pi').getAttribute('aria-description'), '24 个会话');
  await option('Pi').click();
  await page.keyboard.press('Escape');
  await controls.getByText('27 个会话', { exact: true }).click();
  await filter.click();
  assert.equal(await option('Codex').getAttribute('aria-checked'), 'true');
  assert.equal(await option('Pi').getAttribute('aria-checked'), 'true');
  assert.equal(await option('Claude').getAttribute('aria-checked'), 'false');
  await option('隐藏空会话').click();
  assert.equal(await option('Pi').getAttribute('aria-description'), '23 个会话');
  await page.keyboard.press('Escape');
  await controls.getByLabel('搜索会话', { exact: true }).fill('同步项目');
  await controls.getByText('4 条结果', { exact: true }).waitFor();
  await filter.click();
  assert.equal(await option('Codex').getAttribute('aria-description'), '3 个会话');
  assert.equal(await option('Pi').getAttribute('aria-description'), '1 个会话');
});

test('switching left views preserves multiselection, scroll, search and the last right tool', async (t) => {
  const page = await open(t);
  const tree = page.getByRole('tree', { name: '工作区文件' });
  const file = (n) => tree.locator('[data-tree-file="src/item-' + n + '.ts"]');
  const editor = page.locator('[data-native-chat-prompt-editor]').first();
  await editor.fill('未发送的聊天草稿');
  await tree.locator('[data-tree-dir="src"]').click();
  await file('0000').waitFor();
  await tree.evaluate((node) => {
    window.originalTree = node;
    node.scrollTop = 13052;
  });
  await file('0505').click({ modifiers: ['Meta'] });
  await file('0506').click({ modifiers: ['Meta'] });
  const position = await tree.evaluate((node) => node.scrollTop);
  const verify = async () => {
    await side(page, 'left').locator('[role=tree]').waitFor();
    assert.equal(await page.locator('[role=tree]').count(), 1);
    assert.equal(await tree.evaluate((node) => window.originalTree === node), true);
    assert.equal(await tree.evaluate((node) => node.scrollTop), position);
    for (const n of ['0505', '0506']) assert.equal(await file(n).getAttribute('aria-selected'), 'true');
    assert.ok((await tree.getByRole('treeitem').count()) < 70);
    assert.equal(await editor.textContent(), '未发送的聊天草稿');
  };
  await verify();
  await tab(page, 'changes').click();
  await page.locator('[data-source-control-panel]').waitFor();
  const reads = await page.evaluate(() => window.listed.length);
  await left(page, 'workspaces').click();
  await tree.waitFor({ state: 'detached' });
  await page.locator('[data-sidebar-row-path="/alpha"]').waitFor();
  await left(page, 'files').click();
  await verify();
  await page.locator('[data-source-control-panel]').waitFor();
  assert.equal(await page.evaluate(() => window.listed.length), reads);
  await tab(page, 'search').click();
  const global = page.getByRole('combobox', { name: '搜索工作区文件与会话' });
  const local = page.getByRole('combobox', { name: '搜索文件名称' });
  await global.waitFor();
  assert.ok(await global.evaluate((node) => node === document.activeElement));
  await global.fill('item-01');
  await tree.press('Meta+f');
  await local.fill('item-02');
  for (const input of [local, global]) {
    await input.locator('xpath=self::*[@aria-activedescendant]').waitFor();
    assert.ok(
      await input.evaluate((node) => {
        const list = document.getElementById(node.getAttribute('aria-controls'));
        return (
          node.closest('.orca-search-panel').contains(list) &&
          list.contains(document.getElementById(node.getAttribute('aria-activedescendant')))
        );
      }),
    );
  }
  assert.notEqual(await local.getAttribute('aria-controls'), await global.getAttribute('aria-controls'));
  await local.press('ArrowDown');
  assert.equal(await global.inputValue(), 'item-01');
  await left(page, 'workspaces').click();
  await local.waitFor({ state: 'detached' });
  await left(page, 'files').click();
  await global.waitFor();
  assert.equal(await global.inputValue(), 'item-01');
  assert.equal(await local.inputValue(), 'item-02');
  await local.press('Escape');
  await local.press('Escape');
  await verify();
  await left(page, 'workspaces').click();
  await tree.waitFor({ state: 'detached' });
  await left(page, 'files').click();
  await verify();
});

test('returning the explorer keeps the history query, selection and virtual scroll', async (t) => {
  const page = await open(t);
  const input = page.getByLabel('搜索会话', { exact: true });
  await input.fill('历史会话');
  const list = page.locator('.orca-vault-body');
  await page.getByText('999 条结果', { exact: true }).waitFor();
  await tick(page);
  await list.evaluate((node) => (node.scrollTop = 6800));
  const row = page.locator('[data-vault-session="codex:104"]');
  await row.locator('.orca-vault-row-hit').click();
  assert.equal(await row.locator('.orca-vault-row-hit').getAttribute('aria-pressed'), 'true');
  await tick(page);
  const top = await list.evaluate((node) => node.scrollTop);
  assert.ok(top > 6000);
  await left(page, 'workspaces').click();
  await left(page, 'files').click();
  await input.waitFor();
  await tick(page);
  assert.equal(await input.inputValue(), '历史会话');
  assert.equal(await list.evaluate((node) => node.scrollTop), top);
  assert.equal(await row.locator('.orca-vault-row-hit').getAttribute('aria-pressed'), 'true');
});

test('file moves, undo, and workspace row density survive switching left views', async (t) => {
  const page = await open(t);
  const tree = page.getByRole('tree');
  await left(page, 'workspaces').click();
  const primary = page.locator('[data-sidebar-worktree-id="alpha"]');
  assert.equal((await primary.boundingBox()).height, 32);
  await page.locator('[data-native-chat-prompt-editor]').first().fill('草稿');
  await page.locator('[data-project-path="/alpha"] [data-sidebar-agent-tab][aria-current=true]').waitFor();
  assert.equal((await primary.boundingBox()).height, 32);
  await left(page, 'files').click();
  await tree.locator('[data-tree-dir="src"]').click();
  const original = tree.locator('[data-tree-file="src/item-0000.ts"]');
  const destination = tree.locator('[data-tree-dir="docs"]');
  await original.dragTo(destination);
  await page.waitForFunction(() => window.edits.length > 0);
  await left(page, 'workspaces').click();
  await left(page, 'files').click();
  await tree.press('Meta+z');
  await original.waitFor();
  assert.deepEqual(await page.evaluate(() => window.edits.map((op) => [op.path, op.target])), [
    ['src/item-0000.ts', 'docs/item-0000.ts'],
    ['docs/item-0000.ts', 'src/item-0000.ts'],
  ]);
});

test('manual sidebar changes preserve an unsaved file, a terminal and the chat draft', async (t) => {
  const page = await open(t);
  const prompt = page.locator('[data-native-chat-prompt-editor]:visible').first();
  await prompt.fill('chat draft');
  const chatId = await page.locator('[data-native-chat-pane]').getAttribute('data-native-chat-pane');
  await prompt.press('Meta+t');
  const term = page.locator('[data-terminal-pane][data-terminal-status=running] .xterm-helper-textarea');
  await term.waitFor({ state: 'attached' });
  const terminalId = await page.locator('[data-active-group] [data-tab-id]').last().getAttribute('data-tab-id');
  await term.evaluate((node) => (window.activeTerminal = node));
  await left(page, 'workspaces').click();
  await left(page, 'files').click();
  assert.ok(await term.evaluate((node) => window.activeTerminal === node));
  await term.press('a');
  await page.waitForFunction(() => window.terminalWrites.length > 0);
  await page.locator('[data-tree-dir="src"]').click();
  await page.locator('[data-tree-file="src/item-0000.ts"]').dblclick();
  const code = page.locator('[data-file-pane] .monaco-editor .view-line').first();
  await code.click();
  await page.keyboard.press('Home');
  await page.keyboard.type('pending');
  const fileTab = page.locator('[data-tab-id][data-unsaved]');
  await fileTab.waitFor();
  await left(page, 'workspaces').click();
  await left(page, 'files').click();
  assert.match(await code.innerText(), /pending/);
  assert.ok(await fileTab.isVisible());
  await left(page, 'workspaces').click();
  await page.locator('[data-sidebar-agent-tab="' + chatId + '"]').click();
  assert.equal(await prompt.textContent(), 'chat draft');
  await page.locator('.app-sidebar-search').click();
  await page.locator('[data-jump-kind="tab"][data-value="tab:' + terminalId + '"]').click();
  await term.waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => window.terminalStarts), 1);
});

test('sparse root and linked conversation directory follow the explorer and return to the working tree', async (t) => {
  const page = await open(t, { sparse: true });
  const root = page.getByRole('button', { name: '资源管理器根目录' });
  assert.match(await root.innerText(), /src/);
  const tree = page.getByRole('tree');
  await tree.locator('[data-tree-file="src/item-0000.ts"]').waitFor();
  await root.click();
  await page.getByRole('menuitemradio', { name: '仓库根目录' }).click();
  await tree.locator('[data-tree-dir="docs"]').waitFor();
  const prompt = page.locator('[data-native-chat-prompt-editor]').first();
  await left(page, 'workspaces').click();
  await prompt.fill('请查看输出目录');
  await prompt.press('Enter');
  await page
    .locator('[data-file-action-link]')
    .filter({ hasText: '关联目录' })
    .click({ modifiers: ['Meta'] });
  await side(page, 'left').locator('[data-linked-folder="output"]').waitFor();
  await page.getByText('build', { exact: true }).first().click();
  await side(page, 'left').locator('[data-linked-folder="output/build"]').waitFor();
  await page.getByRole('button', { name: '上级文件夹' }).click();
  await side(page, 'left').getByRole('button', { name: '返回', exact: true }).click();
  await side(page, 'left').locator('[data-tree-dir="docs"]').waitFor();
  assert.match(await root.innerText(), /仓库根目录/);
  await page.locator('[role=tree]:focus').waitFor();
});

test('loading more sessions keeps a single virtual list and remembers depth', async (t) => {
  const page = await open(t, { depth: 250 });
  await page.getByText('250 个会话', { exact: true }).waitFor();
  const list = page.locator('.orca-vault-body');
  await list.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await page.getByRole('button', { name: '显示更多会话' }).click();
  await page.getByText('500 个会话', { exact: true }).waitFor();
  await list.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await page.locator('[data-vault-session="codex:499"]').waitFor();
  assert.equal(await page.locator('[data-vault-window]').count(), 1);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('work:ai-vault-view:v1')).depth), 500);
});

test('no project shows workspaces while stored right preferences and manual choices survive reload', async (t) => {
  const empty = await open(t, { empty: true });
  await left(empty, 'workspaces').waitFor();
  await empty.getByText('还没有最近项目').waitFor();
  assert.ok(await left(empty, 'files').isDisabled());
  assert.equal(await empty.locator('[data-explorer-side]').count(), 0);
  const page = await open(t, {
    preferences: { leftSidebarView: 'workspaces', explorerSide: 'right', rightSidebarTab: 'files', previousRightTab: 'changes' },
  });
  await page.locator('[data-source-control-panel]').waitFor();
  await side(page, 'left').waitFor();
  const reload = async () => {
    await page.evaluate(() => sessionStorage.setItem('reload-layout', localStorage.getItem('work-shell-preferences')));
    await page.reload();
  };
  await left(page, 'workspaces').click();
  await reload();
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  await page.locator('[data-native-chat-prompt-editor]').first().press('Meta+Shift+e');
  await side(page, 'left').waitFor();
  await reload();
  await side(page, 'left').waitFor();
  assert.equal(await tab(page, 'explorer').count(), 0);
  assert.equal(await side(page, 'right').count(), 0);
  await page.locator('[data-source-control-panel]').waitFor();
  await page.locator('[data-native-chat-prompt-editor]').first().press('Meta+Shift+0');
  await page.locator('[data-sidebar-active-path="/alpha"]:focus').waitFor();
  await page.locator('[data-sidebar-active-path="/alpha"]').press('Meta+Shift+f');
  await side(page, 'left').locator('[data-file-search-input]:focus').waitFor();
  await page.locator('[data-source-control-panel]').waitFor();
});

test('minimum widths, long labels and both responsive breakpoints keep navigation reachable', async (t) => {
  const page = await open(t, { preferences: { sidebarWidth: 200, rightSidebarWidth: 220 } });
  const trigger = page.locator('[data-explorer-search-toggle]');
  const header = page.locator('[data-vault-controls]');
  await trigger.waitFor();
  assert.equal(await page.locator('[data-sidebar-content-shell]').evaluate((el) => el.clientWidth), 200);
  assert.equal(await page.locator('[data-right-sidebar-open]').evaluate((el) => el.offsetWidth), 220);
  for (const panel of [header, page.locator('[data-explorer-toolbar]')]) {
    assert.ok(
      await panel.evaluate((node) =>
        [...node.querySelectorAll('button')].every((button) => {
          const r = button.getBoundingClientRect(),
            outer = node.getBoundingClientRect();
          return r.width > 0 && r.left >= outer.left && r.right <= outer.right;
        }),
      ),
    );
  }
  await page.locator('[data-tree-dir="src"]').click();
  const tree = page.getByRole('tree');
  await tree.locator('[data-tree-file]').first().waitFor();
  await tree.evaluate((node) => (node.scrollTop = node.scrollHeight));
  await tree.locator('[data-tree-file^="src/检查"]').waitFor();
  assert.ok(await tree.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await trigger.click();
  const input = page.locator('[data-file-search-input]');
  await input.fill('中文');
  await input.evaluate((node) =>
    node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', isComposing: true })),
  );
  assert.equal(await input.inputValue(), '中文');
  await input.press('Escape');
  await input.press('Escape');
  await page.getByLabel('筛选会话', { exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '隐藏空会话' }).waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1180, height: 720 });
  assert.ok(await header.isVisible());
  await page.setViewportSize({ width: 1179, height: 720 });
  await header.waitFor({ state: 'detached' });
  await trigger.waitFor();
  await page.setViewportSize({ width: 760, height: 720 });
  await trigger.waitFor({ state: 'hidden' });
  await page.locator('[data-native-chat-prompt-editor]').first().press('Meta+Shift+e');
  await trigger.waitFor();
  assert.ok(!(await header.isVisible()));
});

test('rename handles IME, then undo after reopening files and keyboard context menus use the same selection', async (t) => {
  const page = await open(t);
  const tree = page.getByRole('tree');
  await tree.locator('[data-tree-dir="src"]').click();
  const original = tree.locator('[data-tree-file="src/item-0000.ts"]');
  await original.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /重命名/ }).click();
  const input = tree.getByRole('textbox', { name: '重命名' });
  await input.fill('000更新.ts');
  await input.evaluate((node) =>
    node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', isComposing: true })),
  );
  assert.equal(await page.evaluate(() => window.edits.length), 0);
  await input.press('Enter');
  await tree.locator('[data-tree-file="src/000更新.ts"]').waitFor();
  await left(page, 'workspaces').click();
  await left(page, 'files').click();
  await tree.press('Meta+z');
  await original.waitFor();
  const moves = await page.evaluate(() => window.edits.map(({ path, target }) => [path, target]));
  assert.deepEqual(moves, [
    ['src/item-0000.ts', 'src/000更新.ts'],
    ['src/000更新.ts', 'src/item-0000.ts'],
  ]);
  await tree.press('Shift+F10');
  await page.getByRole('menuitem', { name: /复制相对路径/ }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[role=tree]:focus').waitFor();
});

test('history dialog supports keyboard search, wraparound selection, opening and focus restoration', async (t) => {
  const page = await open(t);
  const editor = page.locator('[data-native-chat-prompt-editor]').first();
  await editor.fill('/resume');
  await editor.press('Enter');
  const dialog = page.getByRole('dialog', { name: '智能体会话历史' });
  const search = dialog.getByRole('searchbox');
  await search.waitFor();
  await search.press('ArrowUp');
  await dialog.locator('[data-vault-session="codex:998"][data-vault-highlighted=true]').waitFor();
  await search.press('ArrowDown');
  await dialog.locator('[data-vault-session="codex:0"][data-vault-highlighted=true]').waitFor();
  await search.fill('历史会话 612');
  await search.press('Escape');
  assert.equal(await search.inputValue(), '');
  await search.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await editor.evaluate((node) => {
    if (node !== document.activeElement) throw new Error('未恢复焦点');
  });
  await editor.fill('/resume');
  await editor.press('Enter');
  await search.fill('历史会话 612');
  await dialog.getByText('1 条结果').waitFor();
  await search.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('[data-tab-id]').filter({ hasText: '历史会话 612' }).waitFor();
});

test('delayed modules have a loading status without blocking the rest of the workbench', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', agent: 'codex', leftSidebarView: 'workspaces' });
  await page.goto(url);
  const prompt = page.locator('[data-native-chat-prompt-editor]').first();
  await prompt.fill('草稿');
  for (const [chunk, load, trigger, ready] of [
    ['right-sidebar-search', '搜索', () => tab(page, 'search').click(), '[data-search-panel]'],
    ['right-sidebar-source-control', '源代码管理', () => tab(page, 'changes').click(), '[data-source-control-panel]'],
    ['right-sidebar-explorer', '文件列表', () => left(page, 'files').click(), '[data-orca-explorer-shell]'],
    [
      'resource-cleanup',
      '清理选项',
      async () => {
        await page.locator('[data-resource-manager-trigger]').click();
        await page.getByRole('tab', { name: /清理/ }).click();
      },
      '[data-resource-cleanup]',
    ],
  ]) {
    const { promise: pending, resolve: release } = Promise.withResolvers();
    const matcher = '**/' + chunk + '-*.js';
    await page.route(matcher, async (route) => {
      await pending;
      await route.continue();
    });
    const status = page.getByRole('status').filter({ hasText: '正在加载' + load });
    try {
      await trigger();
      await status.waitFor();
      assert.equal(await prompt.textContent(), '草稿');
      if (load === '搜索') {
        await prompt.click();
        await prompt.press('End');
        await page.keyboard.insertText('继续');
      }
    } finally {
      release();
    }
    await page.locator(ready).waitFor();
    await status.waitFor({ state: 'detached' });
    if (load === '搜索') {
      assert.ok(await prompt.evaluate((node) => node.contains(document.activeElement)), '延迟打开搜索不应打断输入');
      await page.keyboard.insertText('输入');
      assert.equal(await prompt.textContent(), '草稿继续输入');
      await prompt.fill('草稿');
    }
    await page.unroute(matcher);
  }
});

test('narrow history actions stay in bounds and preserve the menu trigger on handoff', async (t) => {
  const page = await open(t, { preferences: { sidebarWidth: 200, rightSidebarWidth: 220 } });
  const row = page.locator('[data-vault-session="codex:0"]');
  await row.hover();
  await tick(page);
  const check = () =>
    row.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        overflow: el.scrollWidth - el.clientWidth,
        outside: [...el.querySelectorAll('button')]
          .filter(
            (b) =>
              b.offsetWidth &&
              (b.getBoundingClientRect().left < box.left - 1 ||
                b.getBoundingClientRect().right > box.right + 1 ||
                b.scrollWidth > b.clientWidth + 1),
          )
          .map((b) => b.ariaLabel || b.innerText),
      };
    });
  assert.deepEqual(await check(), { overflow: 0, outside: [] });
  await row.locator('.orca-vault-row-hit').click();
  assert.equal(await row.locator('.orca-vault-row-hit').getAttribute('aria-pressed'), 'true');
  await tick(page);
  assert.deepEqual(await check(), { overflow: 0, outside: [] });
  await page.evaluate(() => {
    // Simulate a rejected clipboard write, then a successful retry without touching the system clipboard.
    let attempts = 0;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        async writeText(text) {
          if (!attempts++) throw new Error('clipboard denied');
          window.copiedPrompt = text;
        },
      },
    });
  });
  const more = row.getByRole('button', { name: '更多操作' });
  const copy = page.getByRole('menuitem', { name: '复制首次提示' });
  await more.click();
  await copy.click();
  await page.getByText('复制首次提示失败', { exact: true }).waitFor();
  await row.locator('.orca-vault-row-hit').click({ button: 'right' });
  await copy.click();
  await page.getByText('已复制首次提示', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.copiedPrompt), '第一条问题 0');
  await row.hover();
  await more.click();
  for (const name of ['打开会话', '在新终端中恢复', '交接给智能体', '打开日志'])
    await page.getByRole('menuitem', { name, exact: true }).click({ trial: true });
  await page.getByRole('menuitem', { name: '交接给智能体' }).click();
  await page.locator('[data-session-handoff][data-action-popover]').waitFor();
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('[data-session-handoff]').waitFor({ state: 'detached' });
  await row.locator('button:focus').waitFor();
});

test('history searches raw and displayed first prompts independently of previews and copies the indexed text intact', async (t) => {
  const prompt = '请检查 **代码示例**&#x20;如下：\nif enabled:\n    print("独特关键词")';
  const page = await open(t, {
    history: [
      { title: '检查文件', firstPrompt: prompt, preview: '运行通过' },
      { title: '旧记录', firstPrompt: '', messages: [{ role: 'user', text: '未索引的提问' }] },
    ],
  });
  const search = page.getByLabel('搜索会话', { exact: true });
  const row = page.locator('[data-vault-session="codex:0"]');
  await search.fill('未索引的提问');
  await page.getByText('1 条结果').waitFor();
  await page.locator('[data-vault-session="codex:1"]').waitFor();
  for (const query of ['运行通过', '独特关键词', '**代码示例**', '代码示例 如下']) {
    await search.fill(query);
    await page.getByText('1 条结果').waitFor();
    await row.waitFor();
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => (window.copied = s) }, configurable: true });
  });
  await row.locator('.orca-vault-row-hit').press('Shift+F10');
  await page.getByRole('menuitem', { name: '复制首次提示' }).click();
  assert.equal(await page.evaluate(() => window.copied), prompt);
  await page.getByRole('button', { name: '清除会话搜索' }).press('Enter');
  assert.equal(await search.inputValue(), '');
  assert.ok(await search.evaluate((el) => el === document.activeElement));
});

test('minimum widths leave room for Chinese text and clickable controls in both searches', async (t) => {
  const page = await open(t, { preferences: { sidebarWidth: 200, rightSidebarWidth: 220 } });
  await page.locator('[data-explorer-search-toggle]').click();
  await tab(page, 'search').click();
  const local = side(page, 'left');
  const global = page.locator('[data-search-panel]');
  for (const panel of [local, global]) {
    const query = panel.getByRole('combobox');
    await query.fill('工作区文件列表');
    const field = panel.locator('[data-combined-search-field]');
    const { width, clipped } = await field.evaluate((node) => ({
      width: node.querySelector('input').clientWidth,
      clipped: node.scrollWidth > node.clientWidth,
    }));
    assert.ok(width >= 110 && !clipped);
    await field.getByRole('button', { name: '使用正则表达式' }).click();
    await field.getByRole('button', { name: '切换搜索详情' }).click();
    await panel.getByLabel('包含文件', { exact: true }).fill('*.ts');
    await field.getByRole('button', { name: '清除搜索' }).click();
    assert.equal(await query.inputValue(), '');
    assert.ok(await query.evaluate((el) => el === document.activeElement));
  }
  await local.getByRole('button', { name: '关闭搜索', exact: true }).click();
  await local.getByRole('combobox').waitFor({ state: 'detached' });
  assert.ok(await global.getByRole('combobox').isVisible());
});

test('repeated first prompts, formatted previews and repeated agent labels stay compact and keyboard accessible', async (t) => {
  const prompt = '检查 **项目主题**&#x20;使用情况';
  const answer = '结果 | 项目 | 占用 | |---|---:| | `src` | **81 MB** |';
  const page = await open(t, {
    history: [
      {
        title: '检查 项目主题 使用情况',
        firstPrompt: prompt,
        preview: '已完成 **主题测试**&#x20;和回归',
        messages: [
          { role: 'user', text: prompt },
          { role: 'assistant', text: answer },
          { role: 'assistant', text: '覆盖浅色与深色，兼容已有的配色与图标。'.repeat(8) },
        ],
      },
      {
        title: '**测试**&#x20;第二条记录',
        firstPrompt: '&lt;img src=x onerror=alert(1)&gt;',
        messages: [
          { role: 'user', text: '&lt;img src=x onerror=alert(1)&gt;' },
          { role: 'assistant', text: '这是一段纯文本。' },
          { role: 'user', text: '是否完成' },
          { role: 'assistant', text: '已经完成。' },
        ],
      },
    ],
  });
  const row = page.locator('[data-vault-session="codex:0"]');
  const second = page.locator('[data-vault-session="codex:1"]');
  assert.match(await row.innerText(), /主题测试 和回归/);
  assert.match(await second.innerText(), /测试 第二条记录/);
  const search = page.getByLabel('搜索会话', { exact: true });
  for (const query of ['主题测试 和回归', '**主题测试**']) {
    await search.fill(query);
    await page.getByText('1 条结果').waitFor();
    await row.waitFor();
  }
  await search.fill('');
  const hit = row.locator('.orca-vault-row-hit');
  await hit.press('Space');
  assert.equal(await hit.getAttribute('aria-pressed'), 'true');
  assert.equal((await row.innerText()).split('检查 项目主题 使用情况').length, 2);
  assert.equal(await second.locator('img').count(), 0);
  assert.doesNotMatch(await row.innerText(), /&#x20;|\*\*|`|\|---/);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => (window.copied = s) }, configurable: true });
  });
  await hit.press('Shift+F10');
  await page.getByRole('menuitem', { name: '复制最近轮次' }).click();
  assert.equal((await page.evaluate(() => window.copied)).split('\n')[0], '智能体 · ' + answer);
  await second.locator('.orca-vault-row-hit').press('Enter');
  await page.locator('[data-tab-id]').filter({ hasText: '测试 第二条记录' }).waitFor();
});

test('resizing a selected history row preserves its metadata and keeps both quick actions in bounds', async (t) => {
  const page = await open(t, {
    preferences: { rightSidebarWidth: 220 },
    theme: 'dark',
    history: [
      {
        id: 'codex:00000000-0000-7000-8000-000000000000',
        model: 'model-' + 'very-long-name-'.repeat(7),
        title: '检查工作树',
        firstPrompt: '验证资源管理器切换时文件树和会话历史的状态。'.repeat(3),
      },
    ],
  });
  const row = page.locator('[data-vault-session]').first();
  await row.locator('.orca-vault-row-hit').click();
  const check = async (wide) => {
    await tick(page);
    await row.hover();
    const bounds = await row.boundingBox();
    assert.equal(bounds.height, 68);
    assert.equal(await row.getAttribute('data-vault-highlighted'), 'true');
    assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.equal(
      await row
        .locator('.orca-vault-row-meta')
        .getByText(/30 条消息/)
        .isVisible(),
      wide,
    );
    assert.equal(
      await row
        .locator('.orca-vault-row-meta')
        .getByText(/model-/)
        .isVisible(),
      wide,
    );
    assert.equal(await row.locator('button').count(), 3);
    for (const label of ['归档会话', '更多操作']) {
      const button = row.getByRole('button', { name: label, exact: true });
      const box = await button.boundingBox();
      assert.ok(box.width >= 24 && box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width + 1, label);
    }
  };
  await check(false);
  const resize = page.getByRole('separator', { name: '调整右侧边栏宽度' });
  await resize.press('End');
  await check(true);
  await resize.press('Home');
  await check(false);
  await row.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '在工作树中恢复' }).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await row.getByRole('button', { name: '更多操作' }).evaluate((el) => el === document.activeElement));
});

test('an empty indexed session keeps its log, menu and filters even when the preview list is null', async (t) => {
  const page = await open(t, {
    history: [{ title: '空会话', firstPrompt: '', preview: '', messages: null, messageCount: 0, model: '' }],
  });
  const row = page.locator('[data-vault-session="codex:0"]');
  await row.getByText('暂无消息预览').waitFor();
  await row.locator('.orca-vault-row-hit').click();
  assert.equal(await row.getAttribute('data-vault-highlighted'), 'true');
  await row.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '打开日志' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: '交接给智能体' }).count(), 0);
  await page.keyboard.press('Escape');
  const search = page.getByLabel('搜索会话', { exact: true });
  await search.fill('空会话');
  await page.getByText('1 条结果').waitFor();
  await row.locator('.orca-vault-row-hit').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '打开会话', exact: true }).click();
  await page.locator('[data-tab-id]').filter({ hasText: '空会话' }).waitFor();
  await page.getByText(/无法读取完整会话/).waitFor();
});

test('single click only selects, double click opens and selection never shifts history or selects text', async (t) => {
  const page = await open(t);
  const list = page.locator('.orca-vault-body');
  const row = page.locator('[data-vault-session="codex:8"]');
  const hit = row.locator('.orca-vault-row-hit');
  const tabs = page.locator('[data-tab-id]');
  const before = await tabs.allTextContents();
  const bounds = await row.boundingBox();
  await hit.click();
  await tick(page);
  assert.deepEqual(await tabs.allTextContents(), before);
  assert.equal(await hit.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await row.boundingBox(), bounds);
  assert.equal(await list.evaluate((el) => el.scrollTop), 0);
  assert.equal(await list.locator('[data-vault-highlighted=true]').count(), 1);
  const title = row.locator('.orca-vault-row-title');
  await title.dblclick();
  await tabs.filter({ hasText: '历史会话 8' }).waitFor();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  assert.deepEqual(await row.boundingBox(), bounds);
  assert.equal(await list.evaluate((el) => el.scrollTop), 0);
});

test('archiving from the menu hides history across reloads and the archive action restores it', async (t) => {
  const page = await open(t, { preferences: { rightSidebarWidth: 220 } });
  const row = page.locator('[data-vault-session="codex:1"]');
  const scope = (name) => page.locator('[data-vault-controls]').getByText(name, { exact: true });
  await row.hover();
  await row.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '归档会话' }).click();
  await row.waitFor({ state: 'detached' });
  await page.reload();
  await page.getByText('999 个会话', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('[aria-label="会话范围"] button').allTextContents(), ['工作区', '归档']);
  assert.equal(await row.count(), 0);
  await scope('归档').click();
  await page.getByText('1 个会话', { exact: true }).waitFor();
  await row.hover();
  await row.getByRole('button', { name: '取消归档' }).click();
  await page.getByText('暂无已归档会话').waitFor();
  await scope('工作区').click();
  await row.waitFor();
  await page.getByText('1000 个会话', { exact: true }).waitFor();
});

test('compact history actions open a read-only log and resume the selected session without changing the chat', async (t) => {
  const id = 'codex:00000000-0000-7000-8000-000000000000';
  const page = await open(t, { preferences: { rightSidebarWidth: 220 }, history: [{ id, title: '检查历史操作' }] });
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.historyCalls = [];
    window.mygo.callWith = async (method, args, ...rest) => {
      const action = method.replace('AppService.', '');
      if (['ReadSessionLog', 'ContinueInTerminal', 'TerminalStart'].includes(action)) window.historyCalls.push([action, ...args]);
      if (action === 'ReadSessionLog') return { text: 'original **record** &#x20;', truncated: true };
      if (action === 'ContinueInTerminal') return { command: 'fixture-resume' };
      return call(method, args, ...rest);
    };
  });
  const prompt = page.locator('[data-native-chat-prompt-editor]:visible').first();
  const permission = page.getByRole('button', { name: /^权限 / });
  await prompt.fill('原聊天草稿');
  const chatId = await page.locator('[data-native-chat-pane]').getAttribute('data-native-chat-pane');
  const previous = await permission.getAttribute('aria-label');
  const row = page.locator('[data-vault-session="' + id + '"]');
  await row.locator('.orca-vault-row-hit').click();
  await row.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '打开日志' }).click();
  const log = page.getByRole('textbox', { name: '文件内容' });
  await page.getByText('会话日志 · 只读').waitFor();
  await page.getByText(/只读快照已达到/).waitFor();
  assert.equal(await log.isEditable(), false);
  assert.equal(await log.inputValue(), 'original **record** &#x20;');
  await row.locator('.orca-vault-row-hit').press('Shift+F10');
  await page.getByRole('menuitem', { name: '在新终端中恢复' }).press('Enter');
  await page.locator('[data-terminal-pane][data-terminal-status=running]').waitFor();
  const [read, resume, start] = await page.evaluate(() => window.historyCalls);
  const session = { workspacePath: '/alpha', agent: 'codex', sessionId: id, model: 'long-model-name-0' };
  assert.deepEqual(read, ['ReadSessionLog', 'codex', id, '/alpha/0.jsonl']);
  assert.deepEqual(resume, ['ContinueInTerminal', session]);
  assert.equal(start[0], 'TerminalStart');
  const { cols, rows, ...launch } = start[1];
  assert.ok(cols > 0 && rows > 0);
  // Agent terminals take structured resume arguments. The command preview is for display only.
  assert.deepEqual(launch, { ...session, command: '' });
  await left(page, 'workspaces').click();
  await page.locator('[data-sidebar-agent-tab="' + chatId + '"]').click();
  assert.equal(await prompt.textContent(), '原聊天草稿');
  assert.equal(await permission.getAttribute('aria-label'), previous);
});

test('sidebar dividers preview the new width and resize the workbench once on release', async (t) => {
  const page = await open(t, { preferences: { sidebarWidth: 280, rightSidebarWidth: 320 }, total: 10 });
  await tab(page, 'changes').click();
  await page.locator('[data-source-control-panel]').waitFor();
  await page.evaluate(() => {
    window.savedSidebarWidths = [];
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'work-shell-preferences') {
        const { sidebarWidth, rightSidebarWidth } = JSON.parse(value);
        window.savedSidebarWidths.push({ sidebarWidth, rightSidebarWidth });
      }
      return set.call(this, key, value);
    };
  });

  const workbench = page.locator('[data-shell-card-slot]');
  const workbenchWidth = async () => (await workbench.boundingBox()).width;
  const saved = () => page.evaluate(() => window.savedSidebarWidths);
  const begin = async (handle) => {
    const { x, y, width, height } = await handle.boundingBox();
    const pointer = { x: x + width / 2, y: y + height / 2 };
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.down();
    await handle.and(page.locator('[data-dragging=true]')).waitFor();
    return { ...pointer, edge: x };
  };
  const cleanup = (handle) => handle.and(page.locator(':not([data-dragging]):not([style*="transform"])')).waitFor();
  const right = page.getByRole('separator', { name: '调整右侧边栏宽度', exact: true });
  const left = page.getByRole('separator', { name: '调整侧边栏宽度', exact: true });
  const initialWidth = await workbenchWidth();

  const from = await begin(right);
  await page.mouse.move(from.x - 72, from.y, { steps: 12 });
  await tick(page);
  assert.equal((await right.boundingBox()).x, from.edge - 72);
  assert.equal(await right.getAttribute('aria-valuenow'), '320');
  assert.equal(await workbenchWidth(), initialWidth);
  assert.deepEqual(await saved(), []);
  await page.mouse.up();
  await cleanup(right);
  assert.equal(await right.getAttribute('aria-valuenow'), '392');
  assert.equal(await workbenchWidth(), initialWidth - 72);
  assert.deepEqual(await saved(), [{ sidebarWidth: 280, rightSidebarWidth: 392 }]);

  const cancel = await begin(right);
  await page.mouse.move(cancel.x - 40, cancel.y);
  await tick(page);
  assert.equal((await right.boundingBox()).x, cancel.edge - 40);
  await page.keyboard.press('Escape');
  await cleanup(right);
  await page.mouse.up();
  assert.equal((await right.boundingBox()).x, cancel.edge);
  assert.equal(await workbenchWidth(), initialWidth - 72);
  assert.equal((await saved()).length, 1);

  const beforeResize = await begin(right);
  await page.mouse.move(beforeResize.x - 40, beforeResize.y);
  await page.setViewportSize({ width: 1240, height: 790 });
  await cleanup(right);
  await page.mouse.up();
  assert.equal(await right.getAttribute('aria-valuenow'), '392');
  assert.equal((await saved()).length, 1);
  await page.setViewportSize({ width: 1280, height: 800 });
  await tick(page);

  const fromLeft = await begin(left);
  await page.mouse.move(fromLeft.x - 120, fromLeft.y, { steps: 8 });
  await tick(page);
  assert.equal((await left.boundingBox()).x, fromLeft.edge - 80);
  assert.equal(await left.getAttribute('aria-valuenow'), '280');
  assert.equal(await workbenchWidth(), initialWidth - 72);
  assert.equal((await saved()).length, 1);
  await page.mouse.up();
  await cleanup(left);
  assert.equal(await left.getAttribute('aria-valuenow'), '200');
  assert.equal(await workbenchWidth(), initialWidth - 72 + 80);
  assert.deepEqual((await saved()).at(-1), { sidebarWidth: 200, rightSidebarWidth: 392 });

  await right.press('ArrowLeft');
  assert.equal(await right.getAttribute('aria-valuenow'), '402');
  await right.press('End');
  assert.equal(await right.getAttribute('aria-valuenow'), await right.getAttribute('aria-valuemax'));
  await right.press('Home');
  assert.equal(await right.getAttribute('aria-valuenow'), '220');
  await right.dblclick();
  assert.equal(await right.getAttribute('aria-valuenow'), '350');
  await left.dblclick();
  assert.equal(await left.getAttribute('aria-valuenow'), '280');
});

test('oversized sidebars yield to the workbench, switch priority and recover saved widths', async (t) => {
  const page = await open(t, { preferences: { sidebarWidth: 420, rightSidebarWidth: 350 } });
  const prompt = page.locator('[data-native-chat-prompt-editor]').first();
  const leftHandle = page.getByRole('separator', { name: '调整侧边栏宽度', exact: true });
  const rightHandle = page.getByRole('separator', { name: '调整右侧边栏宽度', exact: true });
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 720 });
    await tick(page);
  };
  await prompt.fill('保留这段草稿');
  await resize(800);
  await rightHandle.waitFor({ state: 'hidden' });
  await prompt.press('Meta+l');
  await rightHandle.waitFor();
  await tick(page);
  assert.equal(await leftHandle.getAttribute('aria-valuenow'), '220');
  assert.equal(await rightHandle.getAttribute('aria-valuenow'), '220');
  assert.ok((await page.locator('[data-shell-card-slot]').boundingBox()).width >= 320);
  assert.ok((await prompt.boundingBox()).width > 200);
  await resize(779);
  await leftHandle.waitFor({ state: 'hidden' });
  assert.ok(await rightHandle.isVisible());
  await page.getByRole('button', { name: '切换侧边栏', exact: true }).click();
  await leftHandle.waitFor();
  await rightHandle.waitFor({ state: 'hidden' });
  await resize(1280);
  await rightHandle.waitFor();
  assert.equal(await leftHandle.getAttribute('aria-valuenow'), '420');
  assert.equal(await rightHandle.getAttribute('aria-valuenow'), '350');
  assert.equal(await prompt.textContent(), '保留这段草稿');
  await leftHandle.press('Home');
  assert.equal(await leftHandle.getAttribute('aria-valuenow'), '200');
  await leftHandle.press('ArrowRight');
  assert.equal(await leftHandle.getAttribute('aria-valuenow'), '210');
  await leftHandle.press('End');
  assert.equal(await leftHandle.getAttribute('aria-valuenow'), '420');
});

test('handoff keeps nested model choices open independently and cancels a pending full transcript on Escape', async (t) => {
  const page = await open(t, { total: 2 });
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, options) => {
      if (method === 'AppService.SessionDetail') {
        window.readingFull = true;
        return new Promise((resolve) => {
          window.finishFull = () => resolve({});
        });
      }
      return call(method, args, options);
    };
  });
  const initial = await page.locator('[data-tab-id]').count();
  const row = page.locator('[data-vault-session="codex:0"]');
  await row.hover();
  await row.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '交接给智能体', exact: true }).click();
  const surface = page.locator('[data-session-handoff][data-action-popover]');
  await surface.waitFor();
  await surface.locator('[data-handoff-model-trigger]').click();
  const model = page.locator('[data-agent-launch-picker]');
  await model.waitFor();
  await page.keyboard.press('Escape');
  await model.waitFor({ state: 'detached' });
  await surface.waitFor();
  await surface.getByRole('combobox', { name: '交接上下文', exact: true }).click();
  await page.getByRole('option', { name: '完整记录', exact: true }).click();
  await surface.getByRole('button', { name: '开始会话', exact: true }).click();
  await page.waitForFunction(() => window.readingFull);
  await page.keyboard.press('Escape');
  await surface.waitFor({ state: 'detached' });
  await page.evaluate(() => window.finishFull());
  await tick(page);
  assert.equal(await page.locator('[data-tab-id]').count(), initial);
  assert.deepEqual(await page.evaluate(() => window.requests), []);
});

test('handoff module failure stays in a nonmodal Popover and can close, reopen and retry', async (t) => {
  const page = await open(t, { total: 2 });
  const asset = '**/session-handoff-dialog-*.js';
  await page.route(asset, (route) => route.abort());
  const row = page.locator('[data-vault-session="codex:0"]');
  const show = async () => {
    await row.hover();
    await row.getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '交接给智能体', exact: true }).click();
  };
  const failure = page.locator('[data-action-popover]').getByRole('alert').filter({ hasText: '会话交接加载失败' });
  await show();
  await failure.waitFor();
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).pointerEvents), 'auto');
  await page.keyboard.press('Escape');
  await failure.waitFor({ state: 'detached' });
  await row.locator('button:focus').waitFor();
  await show();
  await failure.waitFor();
  await page.unroute(asset);
  await failure.getByRole('button', { name: '重试', exact: true }).click();
  try {
    await page.locator('[data-action-popover][data-session-handoff]').waitFor();
  } catch (error) {
    t.diagnostic(
      await page.locator('[data-action-popover]').evaluateAll((nodes) => ({
        popovers: nodes.map((node) => node.outerHTML),
        focus: document.activeElement?.outerHTML,
      })),
    );
    throw error;
  }
  assert.equal(await page.locator('[data-slot=dialog-overlay]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.requests), []);
});
