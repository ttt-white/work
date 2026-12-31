import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paneMenu, splitPane } from '../support/panes.mjs';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';

function fixtures({ theme, gitChanges = 0, messagesPerSession = 2 }) {
  localStorage.setItem(
    'work-shell-preferences',
    JSON.stringify({
      theme,
      defaultAgent: 'codex',
      leftSidebarView: 'workspaces',
      rightSidebarOpen: false,
      ...(gitChanges && { rightSidebarTab: 'changes', rightSidebarWidth: 320 }),
    }),
  );
  localStorage.setItem('work:sidebar-layout:v1', JSON.stringify({ expanded: ['/alpha', '/beta', '/gamma'] }));
  const topics = [
    '完善工作区分屏和快捷键',
    '检查待提交的工作、过时的生成文件与失败的验证',
    '收集用户反馈',
    '验证跨项目目录',
    '定位终端重连问题',
    '整理本周迭代记录',
    '同步界面配色',
    '检查编辑器状态',
    '修复消息渲染',
    '补充集成测试',
    '恢复会话记录',
    '核对版本信息',
  ];
  const history = topics.map((title, i) => {
    const projectName = ['alpha', 'beta', 'gamma'][i % 3];
    const text = '已在本地完成检查，相关记录保存在项目目录下。';
    return {
      id: 'codex:' + i,
      title,
      projectName,
      projectPath: '/' + projectName,
      agent: 'codex',
      model: 'codex',
      filePath: '/logs/' + i + '.jsonl',
      firstPrompt: title,
      preview: text,
      previewRole: 'assistant',
      messageCount: 2,
      messages: [
        { role: 'user', text: title },
        { role: 'assistant', text },
      ],
      createdAt: Date.now() - (i + 2) * 3600000,
      updatedAt: Date.now() - (i + 1) * 3600000,
    };
  });
  const changes = Array.from({ length: gitChanges }, (_, i) => ({
    path: 'src/features/path-' + (i % 6) + '/workspace-file-' + i + '.tsx',
    status: i % 4 ? 'modified' : 'added',
    staged: i % 4 === 0,
    added: 17,
    removed: 3,
  }));
  const call = window.mygo.callWith;
  window.reads = [];
  window.starts = [];
  window.terminalCloses = [];
  window.mygo.callWith = async (method, args, ...rest) => {
    const name = method.replace('AppService.', '');
    if (changes.length && ['Workspace', 'WorkspaceDetails', 'SelectWorkspace', 'SelectWorkspaceAtRef'].includes(name)) {
      const workspace = await call(method, args, ...rest);
      return { ...workspace, changes, files: changes.map(({ path }) => path) };
    }
    if (name === 'SessionHistoryDepth' || name === 'CachedSessionHistory') return history;
    if (name === 'SessionDetail') {
      const row = history.find((item) => item.filePath === args[0]);
      window.reads.push(row.id);
      const messages =
        messagesPerSession === 2
          ? row.messages.map(({ role, text }) => ({ role, markdown: text }))
          : Array.from({ length: messagesPerSession }, (_, i) => ({
              role: i % 2 ? 'assistant' : 'user',
              markdown:
                i % 2
                  ? '**检查结果**\n\n' + row.preview.repeat(4) + '\n\n- 完成项目 ' + i + '\n- 已保存记录'
                  : row.title + ' ' + i,
            }));
      return { ...row, messages };
    }
    if (name === 'TerminalStart') {
      window.starts.push(args[0]);
      return { id: 'pty-' + window.starts.length, title: 'alpha', command: '' };
    }
    if (name === 'TerminalAttach' || name === 'TerminalStream') return new Promise(() => {});
    if (name === 'TerminalHasWork') return false;
    if (name === 'TerminalClose') {
      window.terminalCloses.push(args[0]);
      return;
    }
    return call(method, args, ...rest);
  };
}
const panes = (page) => page.locator('[data-tab-group-id]:visible');
const active = (page) => page.locator('[data-tab-group-id][data-active-group]');
const editor = (page) => active(page).locator('[data-native-chat-prompt-editor]');
const ids = (page) => panes(page).evaluateAll((nodes) => nodes.map((el) => el.dataset.tabGroupId));
const settle = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
async function open(t, theme = 'light', load = {}) {
  const { page, url } = await previewPage(t);
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.addInitScript({
    content: '(' + desktop + ")({theme:'light',agent:'codex'}); (" + fixtures + ')(' + JSON.stringify({ theme, ...load }) + ');',
  });
  await page.goto(url);
  await editor(page).waitFor();
  await page.locator('[data-sidebar-session="codex:10"]').waitFor();
  return page;
}
async function select(page, index) {
  const hit = page.locator('[data-sidebar-session="codex:' + index + '"] .app-session-hit');
  await hit.click();
  await hit.and(page.locator('[aria-current=true]')).waitFor();
  await active(page)
    .locator('[data-tab-id="' + (await hit.getAttribute('data-sidebar-agent-tab')) + '"]')
    .waitFor();
}
async function snapshot(page, name) {
  if (!process.env.GRID_SHOTS) return;
  await settle(page);
  await page.screenshot({ path: process.env.GRID_SHOTS + '/' + name + '.png' });
}

test('all projects fill one 3×3 grid, reuse the focused cell at capacity and restore its displaced draft', async (t) => {
  const page = await open(t);
  const groups = [];
  for (let i = 0; i < 9; i++) {
    await select(page, i);
    groups.push(await active(page).getAttribute('data-tab-group-id'));
    assert.equal(await panes(page).count(), i + 1);
    assert.equal(
      await active(page).locator('[data-tab-group-body-id]').getAttribute('data-worktree-id'),
      ['/alpha', '/beta', '/gamma'][i % 3],
    );
    if (i === 4) await editor(page).fill('只属于第五个会话的草稿');
    if (i === 6) await snapshot(page, 'asymmetric');
  }
  const filled = await ids(page);
  assert.deepEqual(
    filled,
    [0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => groups[i]),
  );
  assert.equal(await page.locator('.workbench-tab-strip,[data-tab-strip-scroller],[data-native-chat-pane-header]').count(), 0);
  assert.equal(await page.locator('.workbench-pane-header').count(), 9);
  assert.equal(await page.locator('[data-split-id]').count(), 8);
  await select(page, 4);
  assert.deepEqual(await ids(page), filled);
  assert.equal(await editor(page).innerText(), '只属于第五个会话的草稿');
  await snapshot(page, 'full');
  const options = await paneMenu(page);
  assert.equal(await options.getByRole('menuitem', { name: '分屏', exact: true }).isDisabled(), true);
  await snapshot(page, 'menu');
  await page.keyboard.press('Escape');
  await select(page, 9);
  const replaced = await ids(page);
  assert.equal(replaced.length, 9);
  assert.deepEqual(
    replaced.filter((id, i) => id !== filled[i]),
    [replaced[4]],
  );
  assert.equal(
    await editor(page)
      .innerText()
      .then((s) => s.trim()),
    '',
  );
  await editor(page).fill('只属于第十格的内容');
  await select(page, 4);
  assert.deepEqual(await ids(page), filled);
  assert.equal(await editor(page).innerText(), '只属于第五个会话的草稿');
  assert.equal(await page.evaluate(() => window.reads.length), 10);
  await active(page).locator('[data-tab-close-button]').click();
  await active(page).locator('[data-worktree-id="/alpha"]').first().waitFor();
  assert.deepEqual(await ids(page), replaced);
  assert.equal(await editor(page).innerText(), '只属于第十格的内容');
});

test('the Git divider moves without resizing nine loaded chat panes until release', async (t) => {
  const page = await open(t, 'light', { gitChanges: 188, messagesPerSession: 24 });
  for (let i = 0; i < 9; i++) await select(page, i);
  const before = await ids(page);
  assert.equal(before.length, 9);
  for (const id of before) {
    const pane = page.locator('[data-tab-group-id="' + id + '"]');
    await pane.getByText('已保存记录', { exact: true }).last().waitFor();
  }
  await editor(page).press('Meta+Shift+g');
  const panel = page.locator('[data-right-sidebar-open]');
  const rows = panel.locator('[data-source-control-path]');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 188);
  await settle(page);

  await page.evaluate(() => {
    window.sidebarSaves = [];
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'work-shell-preferences') {
        window.sidebarSaves.push(JSON.parse(value).rightSidebarWidth);
      }
      return set.call(this, key, value);
    };
  });
  const saves = () => page.evaluate(() => window.sidebarSaves);
  const workbench = page.locator('[data-shell-card-slot]');
  const paneWidths = () => panes(page).evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
  const workbenchWidth = (await workbench.boundingBox()).width;
  const panelWidth = (await panel.boundingBox()).width;
  const initialPaneWidths = await paneWidths();
  const divider = panel.getByRole('separator', { name: '调整右侧边栏宽度', exact: true });
  const edge = await divider.boundingBox();
  const x = edge.x + edge.width / 2;
  const y = edge.y + 72;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await divider.and(page.locator('[data-dragging=true]')).waitFor();

  for (const delta of [28, -40, -72]) {
    await page.mouse.move(x + delta, y, { steps: 5 });
    await settle(page);
    assert.equal((await divider.boundingBox()).x, edge.x + delta);
    assert.equal(await divider.getAttribute('aria-valuenow'), '320');
    assert.equal((await panel.boundingBox()).width, panelWidth);
    assert.equal((await workbench.boundingBox()).width, workbenchWidth);
    assert.deepEqual(await paneWidths(), initialPaneWidths);
    assert.deepEqual(await saves(), []);
  }

  await page.mouse.up();
  await settle(page);
  assert.equal(await divider.getAttribute('data-dragging'), null);
  assert.equal(await divider.getAttribute('aria-valuenow'), '392');
  assert.equal((await divider.boundingBox()).x, edge.x - 72);
  assert.equal((await panel.boundingBox()).width, panelWidth + 72);
  assert.equal((await workbench.boundingBox()).width, workbenchWidth - 72);
  assert.deepEqual(await saves(), [392]);
  assert.deepEqual(await ids(page), before);
  assert.equal(await rows.count(), 188);
});

test('independent columns, resize, maximize, swap and cross-project sends keep their owners', async (t) => {
  const page = await open(t, 'dark');
  for (let i = 0; i < 5; i++) await select(page, i);
  await snapshot(page, 'dark');
  const before = await ids(page);
  await page.evaluate(() => (window.firstEditor = document.querySelector('[data-native-chat-prompt-editor]')));
  const divider = page.locator('[data-split-id][data-direction=column]').first();
  const other = page.locator('[data-split-id][data-direction=column]').last();
  await divider.press('ArrowDown');
  assert.equal(await divider.getAttribute('aria-valuenow'), '52');
  assert.equal(await other.getAttribute('aria-valuenow'), '50');
  await active(page).getByRole('button', { name: '展开窗格' }).click();
  assert.equal(await panes(page).count(), 1);
  await active(page).getByRole('button', { name: '还原窗格' }).click();
  assert.deepEqual(await ids(page), before);
  assert.equal(await divider.getAttribute('aria-valuenow'), '52');
  assert.ok(await page.evaluate(() => window.firstEditor.isConnected));
  const first = panes(page).first();
  await first.locator('[data-native-chat-prompt-editor]').click();
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  await editor(page).fill('甲项目验证');
  await editor(page).press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  await select(page, 4);
  await editor(page).fill('乙项目验证');
  await editor(page).press('Enter');
  await page.waitForFunction(() => window.requests.length === 2);
  assert.deepEqual(await page.evaluate(() => window.requests.map((r) => r.path)), ['/alpha', '/beta']);
  await first.locator('[data-tab-id]').dragTo(panes(page).last().locator('[data-tab-id]'));
  assert.deepEqual(await ids(page), [before[4], ...before.slice(1, 4), before[0]]);
  await page.setViewportSize({ width: 1060, height: 780 });
  await snapshot(page, 'small');
});

for (const theme of ['light', 'dark']) {
  test(theme + ' pane highlights, resize handles and exact drop previews follow the neutral workspace theme', async (t) => {
    const page = await open(t, theme);
    for (const i of [0, 1, 2, 3]) await select(page, i);
    const style = (element, pseudo) =>
      element.evaluate((el, pseudo) => {
        const css = getComputedStyle(el, pseudo);
        const sample = document.createElement('span');
        el.append(sample);
        const token = (name) => {
          sample.style.backgroundColor = 'var(--' + name + ')';
          return getComputedStyle(sample).backgroundColor;
        };
        const result = {
          background: css.backgroundColor,
          border: css.borderTopColor,
          width: css.width,
          height: css.height,
          selected: token('work-active'),
          header: token('muted'),
          normal: token('border'),
          hover: token('muted-foreground'),
        };
        sample.remove();
        return result;
      }, pseudo);
    const highlight = await style(active(page).locator('header.workbench-pane-header'));
    assert.equal(highlight.background, highlight.header);
    for (const direction of ['row', 'column']) {
      const handle = page.locator('[data-split-id][data-direction=' + direction + ']').first();
      const size = direction === 'row' ? 'width' : 'height';
      await page.mouse.move(1, 1);
      const idle = await style(handle, '::before');
      assert.equal(idle.background, idle.normal);
      assert.equal(idle[size], '1px');
      await handle.hover({ position: direction === 'row' ? { x: 4, y: 90 } : { x: 70, y: 4 } });
      const hover = await style(handle, '::before');
      assert.equal(hover.background, hover.hover);
      assert.equal(hover[size], '2px');
      const box = await handle.boundingBox();
      await page.mouse.down();
      await page.mouse.move(box.x + (direction === 'row' ? 29 : 70), box.y + (direction === 'row' ? 90 : 29), { steps: 4 });
      await settle(page);
      const drag = await style(handle, '::before');
      assert.equal(drag.background, drag.hover);
      assert.equal(drag[size], '2px');
      assert.ok(Number(await handle.getAttribute('aria-valuenow')) > 50);
      if (direction === 'row') await snapshot(page, 'divider-' + theme);
      await page.mouse.up();
      assert.equal(await handle.getAttribute('data-dragging'), null);
    }
    const source = active(page);
    const id = await source.getAttribute('data-tab-group-id');
    const target = panes(page).last();
    const title = await source.locator('[data-tab-id]').boundingBox();
    const body = await target.locator('[data-tab-group-body-id]').boundingBox();
    await page.mouse.move(title.x + 10, title.y + 10);
    await page.mouse.down();
    await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2, { steps: 6 });
    const preview = page.locator('.workbench-drop-preview');
    await preview.waitFor();
    const swap = await style(preview);
    assert.equal(swap.background, swap.selected);
    assert.equal(swap.border, swap.hover);
    assert.deepEqual(await preview.boundingBox(), await target.boundingBox());
    await page.mouse.move(body.x + body.width / 2, body.y + body.height - 25, { steps: 6 });
    await settle(page);
    const dest = await preview.boundingBox();
    assert.ok(dest.height < body.height);
    await snapshot(page, 'drop-' + theme);
    await page.mouse.up();
    await preview.waitFor({ state: 'detached' });
    assert.deepEqual(await page.locator('[data-tab-group-id="' + id + '"]').boundingBox(), dest);
  });
}

test('manual split reuses an empty cell, including across projects, and the split menu respects the per-column limit', async (t) => {
  const page = await open(t);
  await select(page, 0);
  await splitPane(page);
  await active(page).locator('[data-split-pane-landing]').waitFor();
  const area = await active(page).boundingBox();
  await select(page, 1);
  assert.equal(await panes(page).count(), 2);
  assert.deepEqual(await active(page).boundingBox(), area);
  await splitPane(page, 'down');
  await active(page).locator('[data-split-pane-landing]').waitFor();
  const slot = await active(page).getAttribute('data-tab-group-id');
  await select(page, 4);
  assert.equal(await active(page).getAttribute('data-tab-group-id'), slot);
  assert.equal(await panes(page).count(), 3);
  await splitPane(page, 'down');
  await active(page).locator('[data-split-pane-landing]').waitFor();
  await select(page, 3);
  assert.equal(await panes(page).count(), 4);
  assert.equal(await page.locator('[data-split-pane-landing]').count(), 0);
  const menu = await paneMenu(page);
  await menu.getByRole('menuitem', { name: '分屏' }).press('ArrowRight');
  assert.equal(await page.getByRole('menuitem', { name: /向下拆分/ }).isDisabled(), true);
  assert.equal(await page.getByRole('menuitem', { name: /向右拆分/ }).isDisabled(), false);
  await page.keyboard.press('Escape');
  const before = await ids(page);
  await active(page).locator('[data-native-chat-prompt-editor]').press('Meta+Shift+d');
  assert.deepEqual(await ids(page), before);
});

test('terminals share the grid, inherit the selected shell directory and preserve a live PTY across displacement', async (t) => {
  const page = await open(t);
  await select(page, 0);
  await (await paneMenu(page)).getByRole('menuitem', { name: /打开终端/ }).click();
  const terminal = active(page).locator('[data-terminal-status=running]');
  await terminal.waitFor();
  const first = await active(page).getAttribute('data-tab-group-id');
  await splitPane(page, 'down');
  await terminal.waitFor();
  const second = await active(page).getAttribute('data-tab-group-id');
  assert.notEqual(first, second);
  assert.equal(await panes(page).count(), 3);
  assert.deepEqual(
    await page.evaluate(() => window.starts.map(({ workspacePath, inheritCwdFrom }) => [workspacePath, inheritCwdFrom || ''])),
    [
      ['/alpha', ''],
      ['/alpha', 'pty-1'],
    ],
  );
  for (let i = 1; i <= 6; i++) await select(page, i);
  await page.locator('[data-tab-group-id="' + first + '"] .workbench-title').click();
  await terminal.waitFor();
  assert.equal(await panes(page).count(), 9);
  await select(page, 7);
  assert.equal(await panes(page).count(), 9);
  assert.equal(await page.locator('[data-terminal-pane]').count(), 1);
  await active(page).locator('[data-tab-close-button]').click();
  await terminal.waitFor();
  assert.equal(await active(page).getAttribute('data-tab-group-id'), first);
  assert.equal(await page.evaluate(() => window.starts.length), 2);
  assert.deepEqual(await page.evaluate(() => window.terminalCloses), []);
  await active(page).locator('[data-tab-close-button]').click();
  await page.waitForFunction(() => window.terminalCloses.length === 1);
  assert.deepEqual(await page.evaluate(() => window.terminalCloses), ['pty-1']);
  assert.ok((await ids(page)).includes(second));
});

test('a slower project selection cannot steal focus from the last pane clicked', async (t) => {
  const page = await open(t);
  for (const i of [0, 1, 2]) await select(page, i);
  await page.evaluate(() => (window.delaySelection = true));
  const titles = panes(page).locator('.workbench-title');
  await titles.first().click();
  await page.waitForFunction(() => window.selectNow);
  await titles.nth(1).click();
  await page.evaluate(() => {
    window.delaySelection = false;
    window.selectNow();
  });
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  assert.equal(await active(page).locator('[data-tab-group-body-id]').getAttribute('data-worktree-id'), '/beta');
  await editor(page).fill('最后选择的项目');
  await editor(page).press('Enter');
  await page.waitForFunction(() => window.requests.length === 1);
  assert.equal(await page.evaluate(() => window.requests[0].path), '/beta');
});
