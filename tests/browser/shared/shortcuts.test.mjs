import { paneMenu } from '../support/panes.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

async function open(t, mac = true, theme = 'light', preferences = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { leftSidebarView: 'workspaces', explorerSide: 'right', theme, agent: 'codex' });
  await page.addInitScript(
    ({ mac, preferences }) => {
      Object.defineProperty(navigator, 'platform', { value: mac ? 'MacIntel' : 'Win32', configurable: true });
      for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, JSON.stringify(value));
    },
    { mac, preferences },
  );
  // Wrap the desktop stub once it is installed. No real PTY, editor file or workspace is touched.
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  await page.evaluate(() => {
    const base = window.mygo.callWith;
    let next = 0;
    window.writes = [];
    window.fileOps = [];
    window.mygo.callWith = async (method, args, ...rest) => {
      switch (method.replace('AppService.', '')) {
        case 'TerminalStart':
          return { id: 'terminal-' + ++next, title: 'Terminal', command: 'shell' };
        case 'TerminalAttach':
          args[1].listener(btoa('terminal selection\r\nprompt> '));
          return new Promise(() => {});
        case 'TerminalWrite':
          window.writes.push(args);
          return;
        case 'ReadEditorDocument':
          return { kind: 'text', version: '1', content: 'line one\nline two\nline three\n' };
        case 'ReadEditorBase':
          return 'first original\nline two\nlast original\n';
        case 'EditWorkspaceItem':
          window.fileOps.push(args[1]);
          return { path: args[1].path, version: 'updated', restoreId: 'mock-trash' };
        case 'ListWorkspaceDirectory':
          return [{ path: 'main.ts', identity: 'main.ts', version: '1', directory: false, symlink: false, ignored: false }];
        default:
          return base(method, args, ...rest);
      }
    };
  });
  return page;
}
const right = (page) => page.getByRole('button', { name: '切换右侧边栏', exact: true });
const side = (page) => page.locator('[data-right-sidebar-open]');
const editor = (page) => page.locator('[data-native-chat-prompt-editor]:visible').first();
async function shot(page, name) {
  if (process.env.WORK_SHORTCUT_SHOTS) await page.screenshot({ path: process.env.WORK_SHORTCUT_SHOTS + '/' + name + '.png' });
}
async function hint(locator, expected) {
  const page = locator.page();
  await page.mouse.move(10, 10);
  await locator.hover();
  const tooltip = page.getByRole('tooltip').filter({ hasText: expected });
  await tooltip.waitFor({ state: 'attached' });
  assert.equal(await tooltip.textContent(), expected);
  assert.equal(await locator.evaluate((el) => el.closest('[title]')?.title ?? null), null);
  assert.equal(await page.locator('[data-slot=tooltip-content]').count(), 1);
  assert.equal(await locator.getAttribute('aria-describedby'), await tooltip.getAttribute('id'));
  const box = await page.locator('[data-slot=tooltip-content]').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width);
}
async function settings(page, mod = 'Meta') {
  await page.keyboard.press(mod + '+,');
  await page.locator('[data-settings-nav=shortcuts]').click();
  await page.locator('[data-shortcut-search]').waitFor();
}
for (const mac of [true, false]) {
  const mod = mac ? 'Meta' : 'Control';
  test(
    mod + '+L toggles both right sidebar states, panel shortcuts reveal, and dialogs and text entry retain keys',
    async (t) => {
      const page = await open(t, mac, mac ? 'light' : 'dark');
      const label = mac ? '切换右侧边栏 (⌘L)' : '切换右侧边栏 (Ctrl+L)';
      await side(page).waitFor();
      assert.equal(await right(page).getAttribute('aria-keyshortcuts'), mod + '+L');
      await hint(right(page), label);
      await shot(page, mod + '-right');
      await editor(page).fill('保留这段草稿');
      await editor(page).press(mod + '+l');
      await side(page).waitFor({ state: 'detached' });
      await hint(right(page), label);
      await shot(page, mod + '-closed');
      await page.keyboard.press(mod + '+l');
      await side(page).waitFor();
      assert.equal(await editor(page).textContent(), '保留这段草稿');
      await page.keyboard.press(mod + '+Shift+e');
      await page.locator('[data-orca-explorer-shell]').waitFor();
      await page.keyboard.press(mod + '+Shift+e');
      assert.equal(await side(page).isVisible(), true);
      await page.keyboard.press(mod + '+Shift+g');
      await page.locator('[data-source-control-panel]').waitFor();
      await page.keyboard.press(mod + '+Shift+f');
      const query = page.locator('[data-file-search-input]');
      await query.waitFor();
      await query.fill('main');
      await query.press(mod + '+l');
      assert.equal(await query.inputValue(), 'main');
      assert.ok(await side(page).isVisible());
      await query.press('Escape');
      await editor(page).focus();
      await page.keyboard.press(mod + '+k');
      const palette = page.locator('[data-workspace-jump]');
      await palette.waitFor();
      await page.keyboard.press(mod + '+l');
      assert.equal(await side(page).isVisible(), true);
      await page.keyboard.press('Escape');
      await palette.waitFor({ state: 'detached' });
      await page.keyboard.press(mod + '+p');
      const files = page.locator('[data-quick-open]');
      await files.waitFor();
      await files.locator('input').fill('mt:2:3');
      await files.getByText('main.ts', { exact: true }).waitFor();
      await page.keyboard.press('Enter');
      await files.waitFor({ state: 'detached' });
      await page.locator('[data-file-pane="main.ts"]').waitFor();
      await page.locator('.monaco-editor .view-line').first().waitFor();
    },
  );
}

test('remap, reject conflicts, cancel recording, persist, disable and restore a shortcut from settings', async (t) => {
  const page = await open(t);
  await settings(page);
  const query = page.locator('[data-shortcut-search]');
  const row = page.locator('[data-shortcut-action="toggle-right"]');
  const toggle = right(page);
  await shot(page, 'settings');
  await page.keyboard.press('Meta+f');
  assert.equal(await query.evaluate((el) => document.activeElement === el), true);
  await query.fill('cmd+l');
  await row.waitFor();
  assert.equal(await page.locator('[data-shortcut-action]').count(), 1);
  await query.fill('切换右侧');
  const record = row.locator('[data-shortcut-recorder]').first();
  await record.click();
  await page.keyboard.press('Meta+b');
  await row.getByRole('alert').filter({ hasText: '左侧' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await row.locator('[data-shortcut-recorder-active]').count(), 0);
  await record.click();
  await page.keyboard.press('Meta+Shift+u');
  await row.getByText('已修改').waitFor();
  await page.getByRole('button', { name: /^已修改/ }).click();
  assert.equal(await page.locator('[data-shortcut-action]').count(), 1);
  await page.keyboard.press('Meta+,');
  await page.locator('[data-settings-page]').waitFor({ state: 'detached' });
  await hint(toggle, '切换右侧边栏 (⌘⇧U)');
  await editor(page).focus();
  await page.keyboard.press('Meta+l');
  assert.ok(await side(page).isVisible());
  await page.keyboard.press('Meta+Shift+u');
  await side(page).waitFor({ state: 'detached' });
  await page.reload();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-keyshortcuts'), 'Meta+Shift+U');
  await settings(page);
  await row.getByRole('button', { name: '移除 ⌘⇧U' }).click();
  await page.keyboard.press('Meta+,');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-keyshortcuts'), null);
  await hint(toggle, '切换右侧边栏');
  await settings(page);
  await row.getByRole('button', { name: /恢复/ }).click();
  await page.keyboard.press('Meta+,');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-keyshortcuts'), 'Meta+L');
});

test('settings can locate an action, record an alternate key and restore it in a narrow dark layout', async (t) => {
  const page = await open(t, false, 'dark');
  await page.setViewportSize({ width: 780, height: 690 });
  await page.keyboard.press('Control+,');
  await page.getByRole('textbox', { name: '搜索设置' }).fill('Ctrl+L');
  await page.locator('[data-settings-nav=shortcuts]').click();
  const row = page.locator('[data-shortcut-action=toggle-right]');
  await row.waitFor();
  await row.getByRole('button', { name: /添加/ }).click();
  await page.keyboard.press('Control+Shift+u');
  await row.getByText('已修改').waitFor();
  await shot(page, 'settings-narrow');
  assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.keyboard.press('Control+,');
  await right(page).waitFor();
  assert.equal(await right(page).getAttribute('aria-keyshortcuts'), 'Control+L Control+Shift+U');
  await hint(right(page), '切换右侧边栏 (Ctrl+L / Ctrl+Shift+U)');
  await page.keyboard.press('Control+Shift+u');
  await side(page).waitFor();
  await page.keyboard.press('Control+l');
  await side(page).waitFor({ state: 'detached' });
});

test('ports can be opened even when their status item is hidden, and IME and repeated events do not toggle panels', async (t) => {
  const page = await open(t, true, 'light', { 'work:status-items': { ports: false } });
  assert.equal(await page.locator('[data-ports-trigger]').count(), 0);
  await editor(page).focus();
  await page.keyboard.press('Meta+Shift+i');
  await page.locator('[data-ports-panel]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-ports-panel]').waitFor({ state: 'detached' });
  await editor(page).evaluate((el) => {
    for (const flags of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { ctrlKey: true }]) {
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'l', code: 'KeyL', metaKey: true, bubbles: true, cancelable: true, ...flags }),
      );
    }
  });
  assert.equal(await side(page).isVisible(), true);
});

test('terminal priority forwards keys locally while leaving settings reachable', async (t) => {
  const page = await open(t, false);
  await editor(page).press('Control+t');
  const terminal = page.locator('[data-terminal-pane][data-terminal-status=running] .xterm-helper-textarea');
  await terminal.waitFor({ state: 'attached' });
  await terminal.focus();
  await page.keyboard.press('Control+l');
  await side(page).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.writes.length), 0);
  await settings(page, 'Control');
  await page.getByRole('switch', { name: '终端优先' }).click();
  await page.keyboard.press('Control+,');
  await terminal.focus();
  await page.keyboard.press('Control+l');
  await page.waitForFunction(() => window.writes.length > 0);
  await terminal.press('Control+f');
  await page.waitForFunction(() => window.writes.some(([, data]) => data === '\x06'));
  assert.equal(await page.locator('[data-terminal-search]').count(), 0);
  const find = (await paneMenu(page)).getByRole('menuitem', { name: '在终端中查找', exact: true });
  await find.waitFor();
  assert.equal(await find.locator('[data-slot=dropdown-menu-shortcut]').count(), 0);
  await page.keyboard.press('Escape');
  await terminal.focus();
  assert.equal(await side(page).isVisible(), false);
  await page.keyboard.press('Control+,');
  await page.locator('[data-settings-page]').waitFor();
});

test('source editor keeps editing commands, workbench shortcuts and custom word wrap in their own scopes', async (t) => {
  const page = await open(t, false, 'light', {
    'work.keyboard.v1.pc': { overrides: { 'word-wrap': ['Control+Shift+U'], 'show-search-panel': ['Control+Shift+R'] } },
  });
  await editor(page).press('Control+p');
  const files = page.locator('[data-quick-open]');
  await files.locator('input').fill('main.ts:2:3');
  await files.getByText('main.ts', { exact: true }).click();
  const source = page.locator('[data-source-editor] textarea.inputarea').first();
  await source.waitFor({ state: 'attached' });
  await source.press('Control+l');
  await side(page).waitFor({ state: 'detached' });
  await source.press('Control+l');
  await side(page).waitFor();
  await source.press('Alt+z');
  const wrapped = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('work.editor.preferences.v1') || '{}').wordWrap !== false);
  assert.equal(await wrapped(), true);
  await source.press('Control+Shift+u');
  assert.equal(await wrapped(), false);
  await source.press('Control+g');
  const line = page.locator('.quick-input-widget input:visible');
  await line.waitFor();
  await line.press('Escape');
  await source.press('Control+h');
  const replace = page.locator('.find-widget .replace-part textarea:visible').first();
  await replace.waitFor();
  await replace.press('Control+l');
  assert.equal(await side(page).isVisible(), true);
  await replace.press('Escape');
  await source.press('Control+Shift+r');
  const standalone = page.getByRole('tab', { name: '搜索', exact: true });
  await page.getByRole('tab', { name: '搜索', exact: true, selected: true }).waitFor();
  await hint(standalone, '搜索 (Ctrl+Shift+R)');
  await source.press('Control+Shift+f');
  await page.locator('[data-explorer-side=left] [data-file-search-input]').waitFor();
  assert.equal(await standalone.getAttribute('aria-selected'), 'true');
});

test('unbound tab actions can be assigned, reorder the active tab and toggle the quick command list without running a command', async (t) => {
  const page = await open(t, true, 'light', {
    'work.keyboard.v1.mac': {
      overrides: {
        'move-tab-left': ['Meta+Shift+U'],
        'move-tab-right': ['Meta+Shift+I', 'Meta+Shift+Y'],
        'show-ports': [],
        'quick-commands': ['Meta+Shift+J'],
      },
    },
    'work-shell-preferences': {
      theme: 'light',
      defaultAgent: 'codex',
      leftSidebarView: 'workspaces',
      quickCommands: [{ id: 'test', title: '整理', scope: 'global', command: 'check', action: 'draft' }],
    },
  });
  const trigger = (await paneMenu(page)).getByRole('menuitem', { name: /^快捷命令/ });
  assert.match(await trigger.innerText(), /⌘⇧J/);
  await page.keyboard.press('Escape');
  await editor(page).press('Meta+Shift+j');
  const menu = page.getByRole('listbox', { name: '快捷命令' });
  await menu.waitFor();
  await page.keyboard.press('Meta+Shift+j');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await editor(page).textContent(), '');
  await editor(page).fill('保留原会话');
  await editor(page).press('Meta+t');
  const terminal = page.locator('[data-terminal-pane][data-terminal-status=running] .xterm-helper-textarea');
  await terminal.waitFor({ state: 'attached' });
  const positions = () => page.locator('[data-tab-id]').evaluateAll((items) => items.map((item) => item.dataset.tabId));
  const initial = await positions();
  assert.equal(initial.length, 2);
  await terminal.press('Meta+Shift+u');
  assert.deepEqual(await positions(), [initial[1], initial[0]]);
  await terminal.press('Meta+Shift+y');
  assert.deepEqual(await positions(), initial);
  await terminal.press('Meta+Shift+j');
  await menu.waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.writes.length), 0);
});

test('terminal shortcuts copy only a selection, preserve interrupts and never send an action as shell input', async (t) => {
  const page = await open(t, false, 'light', {
    'work.keyboard.v1.pc': { overrides: { 'terminal-clear': ['F7'], 'terminal-paste': ['Control+Shift+U'] } },
  });
  await page.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied.push(text);
        },
        readText: async () => 'clipboard test',
      },
    });
  });
  await editor(page).press('Control+t');
  const pane = page.locator('[data-terminal-pane][data-terminal-status=running]');
  const input = pane.locator('.xterm-helper-textarea');
  await input.waitFor({ state: 'attached' });
  const rows = pane.locator('.xterm-rows');
  await rows.getByText('terminal selection', { exact: false }).first().waitFor();
  await input.press('Control+c');
  await page.waitForFunction(() => window.writes.length === 1);
  assert.equal(await page.evaluate(() => window.writes[0][1]), '\x03');
  await input.press('Control+Shift+a');
  await input.press('Control+c');
  await input.press('Control+Shift+c');
  await page.waitForFunction(() => window.copied.length === 2);
  assert.ok(await page.evaluate(() => window.copied.every((text) => text.includes('terminal selection'))));
  await input.press('F7');
  await rows.getByText('terminal selection', { exact: false }).first().waitFor({ state: 'detached' });
  await input.press('Control+Shift+u');
  await page.waitForFunction(() => window.writes.some(([, text]) => text === 'clipboard test'));
  assert.deepEqual(await page.evaluate(() => window.writes.map(([, text]) => text)), ['\x03', 'clipboard test']);
  await pane.locator('.xterm-screen').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /清屏.*F7/ }).waitFor();
  await page.getByRole('menuitem', { name: /粘贴.*Ctrl\+Shift\+U/ }).waitFor();
});

test('diff navigation keys and controls move between the actual changes and restore the source view', async (t) => {
  const page = await open(t, false, 'light', { 'work.keyboard.v1.pc': { overrides: { 'toggle-changes': ['Control+Shift+U'] } } });
  await editor(page).press('Control+p');
  await page.locator('[data-quick-open]').getByText('main.ts', { exact: true }).click();
  const input = page.locator('[data-source-editor] textarea.inputarea:visible').last();
  const change = page.locator('[data-file-pane] [aria-label="更改"]');
  await hint(change, '未提交的更改 (Ctrl+Shift+U)');
  await input.press('Control+Shift+u');
  const next = page.getByRole('button', { name: '下一个更改', exact: true });
  const previous = page.getByRole('button', { name: '上一个更改', exact: true });
  await next.and(page.locator(':enabled')).waitFor();
  await hint(previous, '上一个更改 (Shift+F7)');
  await hint(next, '下一个更改 (F7)');
  const line = (number) =>
    page.waitForFunction(
      (number) =>
        [...document.querySelectorAll('[data-source-editor] .line-numbers.active-line-number')].some(
          (el) => el.textContent.trim() === String(number),
        ),
      number,
    );
  await input.press('F7');
  await line(3);
  await input.press('Shift+F7');
  await line(1);
  await next.click();
  await line(3);
  await previous.click();
  await line(1);
  await input.press('Control+Shift+u');
  await next.waitFor({ state: 'detached' });
  await page.locator('[data-source-editor] .view-line').first().waitFor();
  assert.equal(await change.getAttribute('data-state'), 'off');
});

test('file actions are scoped to explorer selection and use the configured delete, undo, and redo bindings', async (t) => {
  const page = await open(t, false, 'light', {
    'work.keyboard.v1.pc': { overrides: { 'delete-file': ['Control+Shift+U'], 'undo-file': ['F7'], 'redo-file': ['Shift+F7'] } },
  });
  await editor(page).press('Control+Shift+e');
  const tree = page.getByRole('tree', { name: '工作区文件' });
  const file = tree.locator('[data-tree-file="main.ts"]');
  await file.waitFor();
  await file.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /删除.*Ctrl\+Shift\+U/ }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await file.getAttribute('aria-selected'), 'true');
  await tree.press('Delete');
  assert.equal(await page.evaluate(() => window.fileOps.length), 0);
  await tree.press('Control+Shift+u');
  await page.waitForFunction(() => window.fileOps.length === 1);
  await tree.press('F7');
  await page.waitForFunction(() => window.fileOps.length === 2);
  await tree.press('Shift+F7');
  await page.waitForFunction(() => window.fileOps.length === 3);
  assert.deepEqual(await page.evaluate(() => window.fileOps.map((op) => op.kind)), ['trash', 'restore', 'trash']);
});

test('terminal find stays in the focused pane, navigates matches, handles invalid regex and returns focus', async (t) => {
  const page = await open(t, false);
  await editor(page).press('Control+t');
  const pane = page.locator('[data-terminal-pane][data-terminal-status=running]');
  const terminal = pane.locator('.xterm-helper-textarea');
  await terminal.waitFor({ state: 'attached' });
  const button = (await paneMenu(page)).getByRole('menuitem', { name: /在终端中查找/ });
  assert.match(await button.innerText(), /Ctrl\+F/);
  await page.keyboard.press('Escape');
  await terminal.press('Control+f');
  const region = pane.getByRole('search', { name: '终端查找' });
  const input = region.getByRole('textbox');
  await input.fill('e');
  const result = region.getByRole('status');
  await result.getByText('1/3', { exact: true }).waitFor();
  await input.press('Enter');
  await result.getByText('2/3', { exact: true }).waitFor();
  await input.press('Shift+Enter');
  await result.getByText('1/3', { exact: true }).waitFor();
  await input.fill('TERMINAL');
  await result.getByText('1/1', { exact: true }).waitFor();
  await region.getByRole('button', { name: '区分大小写' }).click();
  await result.getByText('无匹配', { exact: true }).waitFor();
  await region.getByRole('button', { name: '使用正则表达式' }).click();
  await input.fill('(');
  await result.getByText('正则表达式无效').waitFor();
  await input.fill('t[a-z]+');
  await result.getByText('1/2', { exact: true }).waitFor();
  await input.press('Control+f');
  assert.equal(await input.evaluate((el) => el.selectionEnd - el.selectionStart), 7);
  await shot(page, 'terminal-find');
  for (const width of [1280, 800, 360]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const bar = await region.boundingBox();
    const viewport = await pane.locator('[data-terminal-viewport]').boundingBox();
    assert.ok(bar.y + bar.height <= viewport.y, 'search must not cover xterm rows');
    assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok((await input.boundingBox()).width >= 96);
    await result.getByText('1/2', { exact: true }).waitFor();
  }
  await input.press('Escape');
  await region.waitFor({ state: 'detached' });
  assert.ok(await terminal.evaluate((el) => el === document.activeElement));
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await paneMenu(page);
  await button.click();
  await input.waitFor();
  await region.getByRole('button', { name: '关闭终端查找' }).click();
  await region.waitFor({ state: 'detached' });
});

test('restore all confirms, preserves terminal priority, and updates a second open window', async (t) => {
  const page = await open(t, true, 'light', {
    'work.keyboard.v1.mac': { terminalFirst: true, overrides: { 'toggle-right': ['Meta+Shift+U'], 'toggle-left': [] } },
  });
  const peer = await page.context().newPage();
  peer.setDefaultTimeout(6000);
  await peer.addInitScript(desktop, { theme: 'light', agent: 'codex' });
  await peer.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true }));
  await peer.goto(page.url());
  await right(peer).waitFor();
  assert.equal(await right(peer).getAttribute('aria-keyshortcuts'), 'Meta+Shift+U');
  await page.bringToFront();
  await settings(page);
  await page.locator('[data-shortcut-search]').fill('右侧');
  const reset = page.getByRole('button', { name: '恢复全部默认快捷键' });
  await reset.click();
  const dialog = page.locator('[data-system-confirmation]');
  await dialog.getByText(/2 项快捷键/).waitFor();
  await dialog.getByRole('button', { name: '取消' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await right(peer).getAttribute('aria-keyshortcuts'), 'Meta+Shift+U');
  await reset.click();
  await dialog.getByRole('button', { name: '恢复默认' }).click();
  await reset.waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('switch', { name: '终端优先' }).getAttribute('aria-checked'), 'true');
  await peer.bringToFront();
  await right(peer).and(peer.locator('[aria-keyshortcuts="Meta+L"]')).waitFor();
  await editor(peer).press('Meta+l');
  await side(peer).waitFor({ state: 'detached' });
  await peer.close();
});

test('copy context exports the selected code with its path and inclusive lines without mutating the file', async (t) => {
  const page = await open(t);
  await page.evaluate(() =>
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (text) => {
        window.copied = text;
      },
    }),
  );
  await editor(page).press('Meta+p');
  await page.locator('[data-quick-open]').getByText('main.ts', { exact: true }).click();
  const source = page.locator('[data-source-editor] textarea.inputarea').first();
  await source.press('Meta+a');
  await source.press('Meta+Alt+c');
  await page.waitForFunction(() => window.copied);
  assert.equal(
    await page.evaluate(() => window.copied),
    'File: main.ts\nLines: 1-3\n\n\x60\x60\x60ts\nline one\nline two\nline three\n\x60\x60\x60',
  );
  assert.ok(await page.getByRole('button', { name: '保存文件', exact: true }).isDisabled());
});

test('the explorer shortcut only targets left files, including with an old right dock preference', async (t) => {
  const page = await open(t);
  const left = page.locator('[data-left-view=files]');
  assert.equal(await page.locator('[data-activity-item-id=explorer]').count(), 0);
  await hint(left, '显示资源管理器 (⌘⇧E)');
  assert.equal(await left.getAttribute('aria-keyshortcuts'), 'Meta+Shift+E');
  await page.locator('[data-activity-item-id=changes]').click();
  await editor(page).press('Meta+Shift+e');
  await left.and(page.locator('[data-state=on]')).waitFor();
  await page.locator('[data-explorer-side=left] [data-orca-explorer-shell]').waitFor();
  await page.locator('[data-source-control-panel]').waitFor();
});
