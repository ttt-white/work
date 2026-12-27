import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

// Run against the built desktop bundle, with in-memory listings and logs only.
function fixture({ preferences, empty, theme, depth = 1000, sparse, history = [] }) {
  const key = 'work-shell-preferences';
  const saved = localStorage.getItem(key);
  if (!sessionStorage.getItem('started')) {
    localStorage.setItem(key, JSON.stringify({ theme, defaultAgent: 'codex', ...preferences }));
    sessionStorage.setItem('started', '1');
  } else localStorage.setItem(key, sessionStorage.getItem('reload-layout') ?? saved);
  localStorage.setItem('work:ai-vault-view:v1', JSON.stringify({ depth }));
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  const base = window.mygo.callWith;
  const title = '检查很长的文件名称和会话标题能否完整地在展开视图中显示'.repeat(3);
  const rows = Array.from({ length: 1000 }, (_, i) => ({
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
    await first.locator('[data-vault-detail-account]').waitFor();
    assert.match(await first.innerText(), /long-model-name-0/);
    await first.getByRole('button', { name: '收起预览' }).click();
    await page.locator('.orca-vault-body').evaluate((node) => (node.scrollTop = node.scrollHeight));
    await page.locator('[data-vault-session="codex:999"]').waitFor();
    await page.getByRole('button', { name: /索引状态与来源统计/ }).click();
    await page.locator('[data-vault-source-stats]').getByText('Codex').click();
    await page.keyboard.press('Escape');
    await page.getByText('500 / 1000 个会话').waitFor();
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

test('moving the same expanded tree preserves multiselection, scroll, search and the last right tool', async (t) => {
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
  const verify = async (where) => {
    await side(page, where).locator('[role=tree]').waitFor();
    assert.equal(await page.locator('[role=tree]').count(), 1);
    assert.equal(await tree.evaluate((node) => window.originalTree === node), true);
    assert.equal(await tree.evaluate((node) => node.scrollTop), position);
    for (const n of ['0505', '0506']) assert.equal(await file(n).getAttribute('aria-selected'), 'true');
    assert.ok((await tree.getByRole('treeitem').count()) < 70);
    assert.equal(await editor.textContent(), '未发送的聊天草稿');
  };
  await verify('left');
  await tab(page, 'changes').click();
  await page.locator('[data-source-control-panel]').waitFor();
  const reads = await page.evaluate(() => window.listed.length);
  await tab(page, 'explorer').click();
  await verify('right');
  await page.locator('[data-sidebar-row-path="/alpha"]').waitFor();
  await left(page, 'files').click();
  await verify('left');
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
  await tab(page, 'explorer').click();
  await side(page, 'right').waitFor();
  assert.equal(await local.inputValue(), 'item-02');
  await left(page, 'files').click();
  await global.waitFor();
  assert.equal(await global.inputValue(), 'item-01');
  assert.equal(await local.inputValue(), 'item-02');
  await local.press('Escape');
  await local.press('Escape');
  await verify('left');
  await left(page, 'workspaces').click();
  await tree.waitFor({ state: 'detached' });
  await left(page, 'files').click();
  await verify('left');
});

test('returning the explorer keeps the history query, expansion and virtual scroll', async (t) => {
  const page = await open(t);
  const input = page.getByLabel('搜索会话', { exact: true });
  await input.fill('历史会话');
  const list = page.locator('.orca-vault-body');
  await page.getByText('999 条结果', { exact: true }).waitFor();
  await tick(page);
  await list.evaluate((node) => (node.scrollTop = 6800));
  const row = page.locator('[data-vault-session="codex:104"]');
  await row.locator('.orca-vault-row-hit').click();
  await row.locator('[data-vault-detail-account]').waitFor();
  await tick(page);
  const top = await list.evaluate((node) => node.scrollTop);
  assert.ok(top > 6000);
  await tab(page, 'explorer').click();
  await side(page, 'right').waitFor();
  await left(page, 'files').click();
  await input.waitFor();
  await tick(page);
  assert.equal(await input.inputValue(), '历史会话');
  assert.equal(await list.evaluate((node) => node.scrollTop), top);
  await row.locator('[data-vault-detail-account]').waitFor();
});

test('file moves, undo, and workspace row density survive switching sides', async (t) => {
  const page = await open(t);
  const tree = page.getByRole('tree');
  await left(page, 'workspaces').click();
  const primary = page.locator('[data-sidebar-worktree-id="alpha"]');
  assert.equal((await primary.boundingBox()).height, 32);
  await page.locator('[data-native-chat-prompt-editor]').first().fill('草稿');
  await primary.and(page.locator('[data-secondary]')).waitFor();
  assert.equal((await primary.boundingBox()).height, 48);
  await left(page, 'files').click();
  await tree.locator('[data-tree-dir="src"]').click();
  const original = tree.locator('[data-tree-file="src/item-0000.ts"]');
  const destination = tree.locator('[data-tree-dir="docs"]');
  await original.dragTo(destination);
  await page.waitForFunction(() => window.edits.length > 0);
  await tab(page, 'explorer').click();
  await side(page, 'right').waitFor();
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
  await prompt.press('Meta+t');
  const term = page.locator('[data-terminal-pane][data-terminal-status=running] .xterm-helper-textarea');
  await term.waitFor({ state: 'attached' });
  await term.evaluate((node) => (window.activeTerminal = node));
  await tab(page, 'explorer').click();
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
  await tab(page, 'explorer').click();
  await left(page, 'files').click();
  assert.match(await code.innerText(), /pending/);
  assert.ok(await fileTab.isVisible());
  await page.locator('[data-tab-id]').first().click();
  assert.equal(await prompt.textContent(), 'chat draft');
  await page.locator('[data-tab-id]').nth(1).click();
  await term.waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => window.terminalStarts), 1);
});

test('sparse root and linked conversation directory follow the explorer and return to the working tree', async (t) => {
  const page = await open(t, { sparse: true });
  const root = page.getByRole('button', { name: '资源管理器根目录' });
  assert.match(await root.innerText(), /src/);
  const tree = page.getByRole('tree');
  await tree.locator('[data-tree-file="src/item-0000.ts"]').waitFor();
  await tab(page, 'explorer').click();
  await side(page, 'right').waitFor();
  await root.click();
  await page.getByRole('menuitemradio', { name: '仓库根目录' }).click();
  await tree.locator('[data-tree-dir="docs"]').waitFor();
  const prompt = page.locator('[data-native-chat-prompt-editor]').first();
  await prompt.fill('请查看输出目录');
  await prompt.press('Enter');
  await page
    .locator('[data-file-action-link]')
    .filter({ hasText: '关联目录' })
    .click({ modifiers: ['Meta'] });
  await side(page, 'right').locator('[data-linked-folder="output"]').waitFor();
  await page.getByText('build', { exact: true }).first().click();
  await side(page, 'right').locator('[data-linked-folder="output/build"]').waitFor();
  await left(page, 'files').click();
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
  const page = await open(t, { preferences: { rightSidebarTab: 'changes' } });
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
  await tab(page, 'explorer').click();
  await reload();
  await side(page, 'right').waitFor();
  await left(page, 'files').click();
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

test('rename handles IME, then undo on the opposite side and keyboard context menus use the same selection', async (t) => {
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
  await tab(page, 'explorer').click();
  await side(page, 'right').waitFor();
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

test('narrow history actions and expanded content remain on screen', async (t) => {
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
  await row.locator('[data-vault-detail-account]').waitFor();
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
  const copy = row.getByRole('button', { name: '复制首次提示' });
  await copy.click();
  await copy.getByText('复制失败').waitFor();
  await copy.click();
  await copy.getByText('已复制').waitFor();
  assert.equal(await page.evaluate(() => window.copiedPrompt), '第一条问题 0');
  for (const name of ['打开会话', '在新终端中恢复', '交接给智能体', '查看日志'])
    await row.getByRole('button', { name, exact: true }).click({ trial: true });
  await row.getByRole('button', { name: '交接给智能体' }).click();
  await page.locator('[data-session-handoff]').waitFor();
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
  await row.locator('.orca-vault-row-hit').press('Enter');
  await row.getByRole('button', { name: '复制首次提示' }).click();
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
  await row.locator('.orca-vault-row-hit').press('Enter');
  await second.locator('.orca-vault-row-hit').press('Enter');
  await tick(page);
  const firstPrompt = row.locator('[data-ai-vault-first-prompt]');
  const toggle = firstPrompt.getByRole('button', { name: /首次提示/, expanded: false });
  assert.equal(await firstPrompt.locator('p').isVisible(), false);
  assert.equal((await row.innerText()).split('检查 项目主题 使用情况').length, 2);
  assert.equal(await second.locator('[data-ai-vault-first-prompt] p').innerText(), '<img src=x onerror=alert(1)>');
  assert.equal(await second.locator('[data-ai-vault-first-prompt] img').count(), 0);
  assert.deepEqual(await row.locator('.orca-vault-turn-role').allInnerTexts(), ['智能体']);
  assert.deepEqual(await second.locator('.orca-vault-turn-role').allInnerTexts(), ['智能体', '你', '智能体']);
  assert.match(await row.innerText(), /项目 · 占用；src · 81 MB/);
  assert.doesNotMatch(await row.innerText(), /&#x20;|\*\*|`|\|---/);
  const checkGap = async () => {
    await tick(page);
    const a = await row.boundingBox();
    const b = await second.boundingBox();
    assert.equal(b.y - a.y - a.height, 8);
  };
  await checkGap();
  await toggle.press('Enter');
  assert.equal(await firstPrompt.locator('p').innerText(), '检查 项目主题 使用情况');
  await firstPrompt.getByRole('button', { name: '收起首次提示' }).press('Space');
  assert.ok(await toggle.evaluate((el) => el === document.activeElement));
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => (window.copied = s) }, configurable: true });
  });
  await firstPrompt.getByRole('button', { name: '复制首次提示' }).click();
  assert.equal(await page.evaluate(() => window.copied), prompt);
  const last = row.locator('.orca-vault-turn p').last();
  assert.equal((await last.boundingBox()).height, 54);
  await row.getByRole('button', { name: '展开最近轮次' }).press('Enter');
  assert.ok((await last.boundingBox()).height > 54);
  await checkGap();
  await row.getByRole('button', { name: '收起最近轮次' }).press('Enter');
  assert.equal((await last.boundingBox()).height, 54);
  await checkGap();
  assert.equal(await second.getByRole('button', { name: '展开最近轮次' }).count(), 0);
});

test('resizing an expanded Codex history row keeps the toolbar and metadata in bounds without duplication', async (t) => {
  const page = await open(t, {
    preferences: { rightSidebarWidth: 220 },
    theme: 'dark',
    history: [
      {
        id: 'codex:00000000-0000-7000-8000-000000000000',
        model: 'model-' + 'very-long-name-'.repeat(7),
        title: '检查工作树',
        firstPrompt: '请验证资源管理器切换时文件树和会话历史的状态是否会发生变化。'.repeat(3),
        messages: [{ role: 'assistant', text: '回复中的文本会根据侧栏宽度折行。'.repeat(4) }],
      },
    ],
  });
  const row = page.locator('[data-vault-session]').first();
  await row.locator('.orca-vault-row-hit').click();
  const actions = row.getByRole('group', { name: '会话操作' });
  const check = async () => {
    await tick(page);
    const content = await row.innerText();
    assert.equal((content.match(/30 条消息/g) ?? []).length, 1);
    assert.equal((content.match(/model-/g) ?? []).length, 1);
    assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth));
    const bounds = await actions.boundingBox();
    assert.equal(bounds.height, 24);
    for (const label of ['在工作树中恢复', '在新终端中恢复', '交接给智能体', '查看日志']) {
      const button = actions.getByRole('button', { name: label, exact: true });
      const box = await button.boundingBox();
      assert.ok(box.width >= 24 && box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width + 1, label);
    }
  };
  await check();
  const recent = row.getByRole('button', { name: '展开最近轮次' });
  const first = row.getByRole('button', { name: '展开首次提示' });
  await first.waitFor();
  await recent.waitFor();
  const resize = page.getByRole('separator', { name: '调整右侧边栏宽度' });
  await resize.press('End');
  await recent.waitFor({ state: 'hidden' });
  await check();
  await resize.press('Home');
  await recent.waitFor();
  await check();
  await first.press('Space');
  const paragraph = row.locator('[data-ai-vault-first-prompt] p');
  assert.ok((await paragraph.boundingBox()).height > 54);
  await row.getByRole('button', { name: '收起首次提示' }).press('Space');
  assert.equal((await paragraph.boundingBox()).height, 54);
});

test('an empty indexed session keeps its log, menu and filters even when the preview list is null', async (t) => {
  const page = await open(t, {
    history: [{ title: '空会话', firstPrompt: '', preview: '', messages: null, messageCount: 0, model: '' }],
  });
  const row = page.locator('[data-vault-session="codex:0"]');
  await row.getByText('暂无消息预览').waitFor();
  await row.locator('.orca-vault-row-hit').click();
  await row.getByText('暂无更多消息预览').waitFor();
  assert.equal(await row.getByRole('button', { name: '交接给智能体' }).count(), 0);
  await row.getByRole('button', { name: '查看日志' }).click({ trial: true });
  await row.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '打开日志' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: '交接给智能体' }).count(), 0);
  await page.keyboard.press('Escape');
  const search = page.getByLabel('搜索会话', { exact: true });
  await search.fill('空会话');
  await page.getByText('1 条结果').waitFor();
  await row.getByText('暂无更多消息预览').waitFor();
  await row.getByRole('button', { name: '打开会话', exact: true }).click();
  await page.locator('[data-tab-id]').filter({ hasText: '空会话' }).waitFor();
  await page.getByText(/无法读取完整会话/).waitFor();
});

test('expanding history near the bottom only scrolls the clipped part and keeps a tall preview below its group', async (t) => {
  const page = await open(t, {
    history: [
      {},
      {},
      {},
      {
        title: '较长的会话',
        firstPrompt: '本轮需要检查的内容。'.repeat(20),
        messages: ['assistant', 'user', 'assistant'].map((role, i) => ({ role, text: ('长内容 ' + i + ' ').repeat(80) })),
      },
    ],
  });
  const measure = async (row) => {
    await tick(page);
    return row.evaluate((el) => {
      const list = el.closest('.orca-vault-body');
      const group = list.querySelector('.orca-vault-group-header').getBoundingClientRect();
      const viewport = list.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return { top: bounds.top - group.bottom, bottom: bounds.bottom - viewport.bottom, scroll: list.scrollTop };
    });
  };
  const ninth = page.locator('[data-vault-session="codex:8"]');
  const before = await measure(ninth);
  assert.ok(before.bottom <= 0 && before.scroll === 0);
  await ninth.locator('.orca-vault-row-hit').click();
  await ninth.locator('[data-vault-detail-account]').waitFor();
  const after = await measure(ninth);
  assert.ok(after.top > 0 && Math.abs(after.bottom) <= 1 && after.scroll > 0, JSON.stringify(after));
  await ninth.getByRole('button', { name: '收起预览' }).click();
  assert.equal((await measure(ninth)).scroll, after.scroll);
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.locator('.orca-vault-body').evaluate((el) => (el.scrollTop = 0));
  const tall = page.locator('[data-vault-session="codex:3"]');
  await tall.getByRole('button', { name: '展开预览' }).press('Enter');
  await tall.locator('[data-vault-detail-account]').waitFor();
  const opened = await measure(tall);
  assert.ok(Math.abs(opened.top) <= 1 && opened.bottom > 0, JSON.stringify(opened));
  assert.ok(await tall.getByRole('button', { name: '收起预览' }).evaluate((node) => node === document.activeElement));
});

test('expanded sections stay readable at the bottom of ungrouped search results', async (t) => {
  const page = await open(t, {
    preferences: { rightSidebarWidth: 220 },
    history: [
      ...Array.from({ length: 9 }, () => ({})),
      {
        firstPrompt: '窄栏里很长的首次提示。'.repeat(54),
        messages: [{ role: 'assistant', text: '需要展开的长回复。'.repeat(21) }],
      },
    ],
  });
  await page.getByLabel('搜索会话', { exact: true }).fill('历史会话');
  await page.getByText('999 条结果').waitFor();
  const row = page.locator('[data-vault-session="codex:9"]');
  await row.locator('.orca-vault-row-hit').click();
  const viewport = await page.locator('.orca-vault-body').boundingBox();
  const recent = row.getByRole('region', { name: '最近轮次' });
  await recent.getByRole('button', { name: '展开最近轮次' }).press('Enter');
  await tick(page);
  const reply = await recent.boundingBox();
  assert.ok(Math.abs(reply.y + reply.height - viewport.y - viewport.height) <= 1);
  await recent.getByRole('button', { name: '收起最近轮次' }).press('Enter');
  const prompt = row.getByRole('region', { name: '首次提示' });
  await prompt.getByRole('button', { name: '展开首次提示' }).press('Space');
  await tick(page);
  const first = await prompt.boundingBox();
  assert.ok(first.height > viewport.height && Math.abs(first.y - viewport.y) <= 1);
  assert.ok(await prompt.getByRole('button', { name: '收起首次提示' }).evaluate((node) => node === document.activeElement));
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
  const previous = await permission.getAttribute('aria-label');
  const row = page.locator('[data-vault-session="' + id + '"]');
  await row.locator('.orca-vault-row-hit').click();
  const actions = row.getByRole('group', { name: '会话操作' });
  await actions.getByRole('button', { name: '查看日志' }).click();
  const log = page.getByRole('textbox', { name: '文件内容' });
  await page.getByText('会话日志 · 只读').waitFor();
  await page.getByText(/只读快照已达到/).waitFor();
  assert.equal(await log.isEditable(), false);
  assert.equal(await log.inputValue(), 'original **record** &#x20;');
  await actions.getByRole('button', { name: '在新终端中恢复' }).press('Enter');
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
  await page.locator('[data-tab-id]').first().click();
  assert.equal(await prompt.textContent(), '原聊天草稿');
  assert.equal(await permission.getAttribute('aria-label'), previous);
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
