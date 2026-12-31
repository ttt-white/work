import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { paneMenu } from '../support/panes.mjs';
import { previewPage } from '../support/preview.mjs';

function fixture() {
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  const preferences = JSON.parse(localStorage.getItem('work-shell-preferences'));
  localStorage.setItem('work-shell-preferences', JSON.stringify({ ...preferences, rightSidebarOpen: false }));
  // Native commands remain usable after the equivalent keyboard actions are unbound.
  localStorage.setItem('work.keyboard.v1.mac', JSON.stringify({ overrides: { 'toggle-right': [], 'new-agent': [] } }));
  const listeners = new Map();
  window.mygo.on = (name, listener) => {
    const entries = listeners.get(name) ?? new Set();
    listeners.set(name, entries);
    entries.add(listener);
    return () => entries.delete(listener);
  };
  window.menuCommand = (command) => listeners.get('native-menu-command')?.forEach((listener) => listener(command));
  window.menuListeners = () => listeners.get('native-menu-command')?.size ?? 0;
  window.nativeKeys = 0;
  window.addEventListener('keydown', () => window.nativeKeys++);
  window.starts = [];
  window.saved = [];
  const call = window.mygo.callWith;
  window.mygo.callWith = async (method, args, ...rest) => {
    const name = method.replace('AppService.', '');
    if (name === 'SelectWorktree') return call('AppService.SelectWorkspace', [args[0]], ...rest);
    if (['Workspace', 'WorkspaceDetails', 'SelectWorkspace', 'SelectWorkspaceAtRef'].includes(name)) {
      return { ...(await call(method, args, ...rest)), files: ['notes.md'] };
    }
    if (name === 'TerminalStart') {
      window.starts.push(args[0]);
      return { id: 'menu-pty-' + window.starts.length, title: 'Terminal', command: '' };
    }
    if (name === 'TerminalAttach' || name === 'TerminalStream') return new Promise(() => {});
    if (name === 'TerminalHasWork') return false;
    if (name === 'ListWorkspaceDirectory') {
      return [{ path: 'notes.md', identity: 'notes.md', version: '1', directory: false, symlink: false, ignored: false }];
    }
    if (name === 'ReadEditorDocument' || name === 'ReadEditorPreview') {
      return { kind: 'text', content: window.disk ?? 'base', linked: false, version: String(window.saved.length + 1) };
    }
    if (name === 'SaveEditorText') {
      window.saved.push(args);
      window.disk = args[3];
      return String(window.saved.length + 1);
    }
    if (name === 'SetWindowCloseState') {
      window.closeState = args;
      return;
    }
    return call(method, args, ...rest);
  };
}
const active = (page) => page.locator('[data-tab-group-id][data-active-group]');
const panes = (page) => page.locator('[data-tab-group-id]:visible');
const editor = (page) => active(page).locator('[data-native-chat-prompt-editor]');
const menu = (page, command) => page.evaluate((value) => window.menuCommand(value), command);
async function open(t) {
  const { page, url } = await previewPage(t);
  await page.setViewportSize({ width: 1500, height: 950 });
  await page.addInitScript({
    content: '(' + desktop + ')({theme:"light",agent:"codex",leftSidebarView:"workspaces"});(' + fixture + ')();',
  });
  await page.goto(url);
  await editor(page).waitFor();
  await page.waitForFunction(() => window.menuListeners() === 1);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  return page;
}

test('native menu commands use the current pane and latest state without dispatching shortcut keys', async (t) => {
  const page = await open(t);
  const original = await active(page).getAttribute('data-tab-group-id');
  await editor(page).fill('保留原窗格草稿');
  await menu(page, 'toggle-right');
  await page.locator('[data-right-sidebar-open]').waitFor({ state: 'detached' });
  await menu(page, 'toggle-right');
  await page.locator('[data-right-sidebar-open]').waitFor();
  await menu(page, 'split-right');
  await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 2);
  const second = await active(page).getAttribute('data-tab-group-id');
  assert.notEqual(second, original);
  await menu(page, 'new-agent');
  await editor(page).fill('第二个窗格草稿');
  await menu(page, 'previous-pane');
  await page.locator('[data-tab-group-id="' + original + '"][data-active-group]').waitFor();
  assert.equal(await editor(page).innerText(), '保留原窗格草稿');
  await menu(page, 'next-pane');
  await page.locator('[data-tab-group-id="' + second + '"][data-active-group]').waitFor();
  assert.equal(await editor(page).innerText(), '第二个窗格草稿');
  await menu(page, 'expand-pane');
  await active(page).getByRole('button', { name: '还原窗格' }).waitFor();
  assert.equal(await panes(page).count(), 1);
  await menu(page, 'expand-pane');
  await active(page).getByRole('button', { name: '展开窗格' }).waitFor();
  assert.equal(await panes(page).count(), 2);
  await menu(page, 'open-settings');
  await page.locator('[data-settings-page]').waitFor();
  await menu(page, 'new-agent');
  await menu(page, 'show-workspaces');
  await page.locator('[data-settings-page]').waitFor({ state: 'detached' });
  assert.equal(await panes(page).count(), 2);
  assert.equal(await editor(page).innerText(), '第二个窗格草稿');
  await menu(page, 'open-shortcuts');
  await page.locator('[data-shortcut-search]').waitFor();
  await menu(page, 'show-workspaces');
  await page.locator('[data-settings-page]').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.nativeKeys), 0);
  await menu(page, 'quick-open');
  await page.locator('[data-quick-open]').waitFor();
  await menu(page, 'split-down');
  await menu(page, 'open-settings');
  assert.equal(await page.locator('[data-tab-group-id]').count(), 2);
  assert.equal(await page.locator('[data-settings-page]').count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('[data-quick-open]').waitFor({ state: 'detached' });
  await menu(page, 'unknown-command');
  assert.equal(await panes(page).count(), 2);
});

test('native close preserves pinned and running task confirmations', async (t) => {
  const page = await open(t);
  await (await paneMenu(page)).getByRole('menuitem', { name: '固定', exact: true }).click();
  await active(page).locator('[data-pinned=true]').waitFor();
  await menu(page, 'close-tab');
  const pinned = page.getByRole('dialog', { name: '关闭固定标签页？' });
  await pinned.waitFor();
  await menu(page, 'new-tab');
  assert.equal(await page.evaluate(() => window.starts.length), 0);
  await pinned.getByRole('button', { name: '取消', exact: true }).click();
  await pinned.waitFor({ state: 'detached' });
  await (await paneMenu(page)).getByRole('menuitem', { name: '取消固定', exact: true }).click();
  await editor(page).fill('等待');
  await editor(page).press('Enter');
  await page.waitForFunction(() => !!window.finishTurn);
  await menu(page, 'close-tab');
  const running = page.locator('[data-running-close=chat]');
  await running.waitFor();
  await menu(page, 'open-settings');
  assert.equal(await page.locator('[data-settings-page]').count(), 0);
  await running.getByRole('button', { name: '取消', exact: true }).click();
  await running.waitFor({ state: 'detached' });
  await menu(page, 'close-tab');
  await running.getByRole('button', { name: '停止并关闭', exact: true }).click();
  await running.waitFor({ state: 'detached' });
});

test('native save and close use the existing unsaved file workflow', async (t) => {
  const page = await open(t);
  await menu(page, 'show-files');
  await page.getByRole('tree', { name: '工作区文件' }).locator('[data-tree-file="notes.md"]').click();
  const document = page.getByRole('textbox', { name: '富文本编辑器' });
  await document.getByText('base', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' first edit');
  await active(page).locator('[data-unsaved=true]').waitFor();
  await menu(page, 'save');
  await page.waitForFunction(() => window.saved.length === 1);
  await active(page).locator('[data-unsaved=true]').waitFor({ state: 'detached' });
  assert.match(await page.evaluate(() => window.saved[0][3]), /first edit/);
  await document.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' second edit');
  await active(page).locator('[data-unsaved=true]').waitFor();
  await menu(page, 'close-tab');
  const confirm = page.locator('[data-editor-close=tab]');
  await confirm.waitFor();
  await menu(page, 'next');
  assert.deepEqual(await page.evaluate(() => window.selections), []);
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await confirm.waitFor({ state: 'detached' });
  assert.match(await document.innerText(), /second edit/);
  await menu(page, 'close-tab');
  await confirm.getByRole('button', { name: '保存并关闭', exact: true }).click();
  await page.waitForFunction(() => window.saved.length === 2);
  await confirm.waitFor({ state: 'detached' });
  await page.locator('[data-file-pane="notes.md"]').waitFor({ state: 'detached' });
  assert.match(await page.evaluate(() => window.saved[1][3]), /second edit/);
});

test('native commands target only the receiving window and use normal workspace selection', async (t) => {
  const page = await open(t);
  const peer = await open(t);
  await page.bringToFront();
  await menu(page, 'new-tab');
  await page.waitForFunction(() => window.starts.length === 1);
  assert.equal(await peer.evaluate(() => window.starts.length), 0);
  await menu(page, 'next');
  await page.waitForFunction(() => window.selections.at(-1) === '/beta');
  assert.deepEqual(await peer.evaluate(() => window.selections), []);
  await menu(page, 'previous');
  await page.waitForFunction(() => window.selections.at(-1) === '/alpha');
  await menu(page, 'workspace-board');
  await page.locator('[data-workspace-board]').waitFor();
  await menu(page, 'new-agent');
  assert.equal(await page.locator('[data-workspace-board]').isVisible(), true);
});
