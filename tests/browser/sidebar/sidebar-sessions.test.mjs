import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from '../support/desktop.mjs';
import { previewPage } from '../support/preview.mjs';
import { openWorkspace } from '../support/workspace.mjs';

function fixture({ theme, narrow, grouped }) {
  localStorage.setItem(
    'work-shell-preferences',
    JSON.stringify({
      theme,
      defaultAgent: 'codex',
      leftSidebarView: 'workspaces',
      sidebarWidth: narrow ? 200 : 280,
      rightSidebarWidth: narrow ? 220 : 324,
    }),
  );
  if (!sessionStorage.getItem('started')) {
    sessionStorage.setItem('started', '1');
    localStorage.setItem('work:sidebar-layout:v1', JSON.stringify({ expanded: ['/beta'] }));
    localStorage.setItem(
      'work-sidebar-project-meta',
      JSON.stringify({
        '/alpha': { displayName: 'cps-monorepo', ...(grouped && { group: '开发' }) },
        '/beta': { displayName: 'test' },
      }),
    );
  }
  const subjects = [
    '检查设备工具库的新增功能和显示效果',
    '排查任务超时',
    '同步项目配置',
    '修复滚动问题',
    '校对更新日志',
    '保留本地修改',
    '验证测试脚本',
    '工作树迁移',
    '整理变更记录',
    '测试页面切换',
  ];
  const history = subjects.map((title, i) => ({
    id: 'codex:' + i,
    agent: 'codex',
    title,
    firstPrompt: '首条提问' + i,
    preview: '已完成该任务的测试 ' + i,
    previewRole: 'assistant',
    messages: [
      { role: 'user', text: '首条提问' + i },
      { role: 'assistant', text: '已完成该任务的测试 ' + i },
    ],
    messageCount: i + 2,
    model: 'test-model',
    projectPath: i < 8 ? '/alpha' : '/beta',
    projectName: i < 8 ? 'cps-monorepo' : 'test',
    filePath: '/logs/' + i + '.jsonl',
    createdAt: Date.now() - (i + 2) * 3600000,
    updatedAt: Date.now() - (i + 1) * 3600000,
  }));
  const call = window.mygo.callWith;
  window.scans = 0;
  window.mygo.callWith = async (method, args, ...rest) => {
    const name = method.replace('AppService.', '');
    if (name === 'SessionHistoryDepth' || name === 'CachedSessionHistory') return history;
    if (name === 'ListWorktrees') window.scans++;
    return call(method, args, ...rest);
  };
}
async function open(t, options = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript({
    content: '(' + desktop + ")({theme:'light',agent:'codex'}); (" + fixture + ')(' + JSON.stringify(options) + ');',
  });
  await page.goto(url);
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  await page.locator('[data-sidebar-session="codex:0"]').waitFor();
  await page.locator('[data-vault-session="codex:0"]').waitFor();
  await page.locator('[data-native-chat-prompt-editor]:visible').first().waitFor();
  return page;
}
const folder = (page, id) => page.locator('[data-project-path="/' + id + '"]');
const title = (page, id) => folder(page, id).locator('.app-project-header');
const row = (page, i) => page.locator('[data-vault-session="codex:' + i + '"]');
const idle = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

test('folder name, icon and keyboard only toggle children without refreshing the current conversation', async (t) => {
  const page = await open(t);
  const alpha = title(page, 'alpha');
  const beta = title(page, 'beta');
  const input = page.locator('[data-active-group] [data-native-chat-prompt-editor]');
  const search = page.getByLabel('搜索会话', { exact: true });
  const selected = row(page, 1).locator('.orca-vault-row-hit');
  const sessions = folder(page, 'beta').locator('[data-sidebar-session]');
  await input.fill('保持这份草稿');
  await search.fill('排查任务超时');
  await selected.click();
  await idle(page);
  await page.evaluate(() => {
    const nodes = [
      '[data-workbench-root]',
      '[data-active-group]',
      '[data-active-group] [data-native-chat-prompt-editor]',
      '[data-ai-vault-panel]',
      '[data-vault-highlighted=true]',
      '[data-sidebar-active-path]',
    ].map((selector) => document.querySelector(selector));
    const calls = [];
    const call = window.mygo.callWith;
    window.mygo.callWith = (method, ...rest) => {
      if (
        /\.(SelectWorkspace|SelectWorkspaceAtRef|SelectWorktree|Workspace|WorkspaceDetails|ListWorktrees|SessionDetail|SessionHistoryDepth|CachedSessionHistory|SessionProjectGroups)$/.test(
          method,
        )
      )
        calls.push(method);
      return call(method, ...rest);
    };
    window.inspectFolders = () => ({ mounted: nodes.every((el) => el.isConnected), calls, selections: window.selections });
  });
  const check = async (expanded) => {
    assert.equal(await beta.getAttribute('aria-expanded'), String(expanded));
    assert.equal(await sessions.count(), expanded ? 2 : 0);
    assert.equal(await alpha.getAttribute('aria-current'), 'page');
    assert.equal(await alpha.getAttribute('aria-expanded'), 'true');
  };
  for (const target of [beta.locator('.app-project-name'), beta.locator('[data-repo-header-collapse-affordance]'), beta]) {
    await target.click();
    await check(false);
    await target.click();
    await check(true);
  }
  await beta.press('ArrowLeft');
  await check(false);
  await beta.press('ArrowRight');
  await check(true);
  await beta.press('Enter');
  await check(false);
  await alpha.click();
  assert.equal(await alpha.getAttribute('aria-expanded'), 'false');
  await alpha.press('Space');
  await check(false);
  await idle(page);
  assert.deepEqual(await page.evaluate(() => window.inspectFolders()), { mounted: true, calls: [], selections: [] });
  assert.equal(await input.innerText(), '保持这份草稿');
  assert.equal(await search.inputValue(), '排查任务超时');
  assert.equal(await selected.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  await page.reload();
  await page.locator('[data-sidebar-worktree-id="gamma"]').waitFor();
  await check(false);
});

test('vertical menu and workspace shortcuts still open the requested project without toggling its folder', async (t) => {
  const page = await open(t);
  const beta = title(page, 'beta');
  await beta.click();
  await beta.hover();
  await folder(page, 'beta').getByRole('button', { name: 'test 项目操作' }).click();
  await page.getByRole('menuitem', { name: '打开工作区', exact: true }).click();
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  assert.equal(await beta.getAttribute('aria-expanded'), 'false');
  const mod = await page.evaluate(() => (navigator.platform.includes('Mac') ? 'Meta' : 'Control'));
  await beta.press(mod + '+1');
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  await title(page, 'alpha').press(mod + '+Shift+ArrowDown');
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  assert.equal(await beta.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await page.evaluate(() => window.selections), ['/beta', '/alpha', '/beta']);
});

test('history has only workspace and archive tabs, with agent counts and broader scopes in a single filter menu', async (t) => {
  const page = await open(t, { narrow: true });
  const controls = page.locator('[data-vault-controls]');
  const tabs = controls.locator('[aria-label="会话范围"] button');
  assert.deepEqual(await tabs.allTextContents(), ['工作区', '归档']);
  const widths = await tabs.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().width));
  assert.ok(Math.abs(widths[0] - widths[1]) <= 1);
  await controls.getByText('8 个会话', { exact: true }).click();
  assert.equal(await page.locator('[data-slot=popover-content], [role=menu]').count(), 0);
  const filter = controls.getByRole('button', { name: '筛选会话' });
  const changeScope = async (name, count) => {
    await filter.click();
    const codex = page.getByRole('menuitemcheckbox', { name: 'Codex', exact: true });
    assert.equal(await codex.getAttribute('aria-checked'), 'true');
    assert.equal(await codex.getAttribute('aria-description'), count + ' 个会话');
    await page.getByRole('menuitem', { name: /^范围/ }).press('ArrowRight');
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  await changeScope('全部工作区', 8);
  await row(page, 9).waitFor();
  await controls.getByText('全部工作区 · 10 个会话').waitFor();
  await row(page, 9).hover();
  await row(page, 9).getByRole('button', { name: '归档会话' }).click();
  await row(page, 9).waitFor({ state: 'detached' });
  await changeScope('当前项目', 9);
  await controls.getByText('当前项目 · 8 个会话').waitFor();
  await tabs.last().click();
  await row(page, 9).waitFor();
  await filter.click();
  assert.equal(await page.getByRole('menuitem', { name: /^范围/ }).count(), 0);
  await page.keyboard.press('Escape');
  await tabs.first().click();
  await controls.getByText('当前项目 · 8 个会话').waitFor();
  await filter.click();
  await page.getByRole('menuitem', { name: '重置视图' }).click();
  await controls.getByText('8 个会话', { exact: true }).waitFor();
  assert.equal(await row(page, 9).count(), 0);
});

for (const theme of ['light', 'dark']) {
  test(
    theme + ' switching between two expanded workspaces leaves lists, controls and the last confirmed chat in place',
    async (t) => {
      const page = await open(t, { theme, narrow: theme === 'dark' });
      const alpha = folder(page, 'alpha');
      const beta = folder(page, 'beta');
      assert.equal(await alpha.locator('[data-sidebar-session]').count(), 5);
      assert.equal(await beta.locator('[data-sidebar-session]').count(), 2);
      await alpha.getByText('+ 还有 3 个').click();
      assert.equal(await alpha.locator('[data-sidebar-session]').count(), 8);
      await alpha.getByText('收起', { exact: true }).click();
      await title(page, 'beta').hover();
      await idle(page);
      await page.evaluate(() => {
        window.delaySelection = true;
        const list = document.querySelector('#sidebar-project-list');
        const nodes = [
          ...list.querySelectorAll('[data-sidebar-row-path], .app-session-hit'),
          document.querySelector('[data-ai-vault-panel]'),
          document.querySelector('[data-workbench-root]'),
        ];
        const top = nodes.map((el) => el.getBoundingClientRect().top);
        const scroller = list.closest('.app-projects');
        const scroll = scroller.scrollTop;
        const scans = window.scans;
        const issues = new Set();
        let frame;
        let frames = 0;
        const sample = () => {
          frames++;
          nodes.forEach((el, i) => {
            if (!el.isConnected || el.offsetHeight === 0 || el.getBoundingClientRect().top !== top[i])
              issues.add('moved or replaced ' + i);
            if (getComputedStyle(el).opacity !== '1') issues.add('dimmed ' + i);
          });
          if (scroller.scrollTop !== scroll) issues.add('scroll jump');
          if (list.querySelectorAll('[aria-current=page]').length !== 1) issues.add('lost selection');
          if (!document.querySelector('[data-workbench-root] [data-native-chat-prompt-editor]')) issues.add('empty workbench');
          if (window.scans !== scans) issues.add('unnecessary worktree scan');
          frame = requestAnimationFrame(sample);
        };
        sample();
        window.stopSampling = () => {
          cancelAnimationFrame(frame);
          return { frames, issues: [...issues] };
        };
      });
      await openWorkspace(page, 'beta');
      await page.waitForFunction(() => window.selectNow);
      await idle(page);
      assert.equal(await title(page, 'alpha').getAttribute('aria-current'), 'page');
      await page.evaluate(() => {
        window.delaySelection = false;
        window.selectNow();
      });
      await row(page, 8).waitFor();
      await idle(page);
      for (const id of ['alpha', 'beta', 'alpha']) {
        await openWorkspace(page, id);
        await page.locator('[data-sidebar-active-path="/' + id + '"]').waitFor();
        await idle(page);
      }
      await page.evaluate(() => {
        window.unavailablePath = '/beta';
      });
      await openWorkspace(page, 'beta');
      await page.getByText('工作区离线', { exact: true }).waitFor();
      await idle(page);
      assert.equal(await title(page, 'alpha').getAttribute('aria-current'), 'page');
      const stats = await page.evaluate(() => window.stopSampling());
      t.diagnostic(JSON.stringify(stats));
      assert.ok(stats.frames >= 10);
      assert.deepEqual(stats.issues, []);
    },
  );
}

test('vertical menu buttons share context actions, preserve selection and never open the conversation', async (t) => {
  const page = await open(t, { grouped: true });
  const alpha = folder(page, 'alpha');
  const session = alpha.locator('[data-sidebar-session="codex:1"]');
  const vault = row(page, 1);
  const initial = await page.locator('[data-tab-id]').allTextContents();
  for (const [target, name] of [
    [page.locator('[data-project-group="开发"] > .app-project-header-wrap'), '开发 的分组操作'],
    [alpha.locator('.app-project-header-wrap'), 'cps-monorepo 项目操作'],
    [session, '会话操作'],
    [vault, '更多操作'],
  ]) {
    const more = target.getByRole('button', { name, exact: true });
    await target.hover();
    await more.locator('svg.lucide-ellipsis-vertical').waitFor();
    await more.click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    const items = await menu.getByRole('menuitem').allTextContents();
    assert.ok(items.length > 1);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await target.locator('button').first().click({ button: 'right' });
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), items);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.locator('[data-tab-id]').allTextContents(), initial);
  }
  await title(page, 'alpha').dblclick();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  await session.locator('.app-session-hit').dblclick();
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  await page.locator('[data-tab-id]').filter({ hasText: '排查任务超时' }).waitFor();
});

test('history uses the app selection color, releases hover actions, and keeps message text selectable', async (t) => {
  const page = await open(t);
  const selected = row(page, 1);
  const hit = selected.locator('.orca-vault-row-hit');
  await hit.click();
  await title(page, 'beta').hover();
  await idle(page);
  const styles = await selected.evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--work-selection)';
    el.append(probe);
    const active = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      active,
      background: getComputedStyle(el).backgroundColor,
      actions: getComputedStyle(el.querySelector('.orca-vault-row-actions')).opacity,
    };
  });
  assert.equal(styles.background, styles.active);
  assert.equal(styles.actions, '0');
  await hit.press('Enter');
  const message = page.locator('[data-active-group]').getByText('首条提问1', { exact: true }).first();
  await message.waitFor();
  assert.notEqual(await message.evaluate((node) => getComputedStyle(node).userSelect), 'none');
  await message.selectText();
  assert.match(await page.evaluate(() => window.getSelection().toString()), /首条提问1/);
});

test('archive, undo and restore stay in sync across folders, recents, jump and full-text search', async (t) => {
  const page = await open(t);
  const recent = page.locator('[data-sidebar-section=recent]');
  await recent.getByText('最近', { exact: true }).click();
  const entry = folder(page, 'alpha').locator('[data-sidebar-session="codex:1"]');
  const other = recent.locator('[data-sidebar-session="codex:1"]');
  const archive = async () => {
    await entry.hover();
    await entry.getByRole('button', { name: '归档会话' }).click();
    await entry.waitFor({ state: 'detached' });
    await other.waitFor({ state: 'detached' });
    await row(page, 1).waitFor({ state: 'detached' });
  };
  await other.waitFor();
  await archive();
  await page.locator('[data-toast-undo]').click();
  await other.waitFor();
  await row(page, 1).waitFor();
  await archive();
  const checkJump = async (visible) => {
    await page.locator('.app-sidebar-search').click();
    await page.locator('[data-workspace-jump] input[placeholder="跳转到..."]').fill('首条提问1');
    await idle(page);
    assert.equal(await page.locator('[data-jump-kind=session], [data-jump-kind=tab]').count(), Number(visible));
    await page.keyboard.press('Escape');
    await page.locator('[data-workspace-jump] input[placeholder="跳转到..."]').waitFor({ state: 'hidden' });
  };
  await checkJump(false);
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'AppService.SearchWorkspaceText') return { matches: [], truncated: false };
      if (method === 'AppService.SearchSessionContent') {
        window.scanned = args[0];
        return {
          matches: [{ id: 'codex:1', title: '排查任务超时', agent: 'codex', preview: '排查任务超时', role: 'user', message: 1 }],
          truncated: false,
        };
      }
      return call(method, args, ...rest);
    };
  });
  await page.locator('[data-activity-item-id=search]').click();
  const search = page.locator('[data-search-panel]');
  const query = search.getByRole('combobox');
  await query.fill('排查任务超时');
  assert.equal(await search.getByText('排查任务超时', { exact: true }).count(), 0);
  await query.press((await page.evaluate(() => navigator.platform.includes('Mac'))) ? 'Meta+Enter' : 'Control+Enter');
  await page.waitForFunction(() => window.scanned === '排查任务超时');
  await idle(page);
  assert.doesNotMatch(await search.innerText(), /排查任务超时/);
  await page.locator('[data-activity-item-id=ai-vault]').click();
  await page.locator('[data-vault-controls]').getByText('归档', { exact: true }).click();
  await row(page, 1).locator('.orca-vault-row-hit').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '取消归档' }).click();
  await entry.waitFor();
  await other.waitFor();
  await checkJump(true);
});

test('opening a session in another folder never commits a blank chat and preserves the original draft', async (t) => {
  const page = await open(t);
  const active = page.locator('[data-active-group]');
  const input = active.locator('[data-native-chat-prompt-editor]');
  await input.fill('只属于原文件夹的草稿');
  const target = folder(page, 'beta').locator('[data-sidebar-session="codex:9"]');
  await page.evaluate(() => {
    window.delaySelection = true;
    const issues = [];
    const observe = new MutationObserver(() => {
      if (
        document.querySelector('[data-sidebar-active-path="/beta"]') &&
        !document.querySelector('[data-active-group] [data-tab-id]')?.textContent.includes('测试页面切换')
      )
        issues.push('intermediate tab');
    });
    observe.observe(document.querySelector('.app-layout'), {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-sidebar-active-path'],
    });
    window.stopObserving = () => {
      observe.disconnect();
      return issues;
    };
  });
  await target.locator('.app-session-hit').click();
  await page.waitForFunction(() => window.selectNow);
  assert.equal(await input.innerText(), '只属于原文件夹的草稿');
  await page.evaluate(() => {
    window.delaySelection = false;
    window.selectNow();
  });
  await active.locator('[data-tab-id]').filter({ hasText: '测试页面切换' }).waitFor();
  await target.locator('[aria-current=true]').waitFor();
  assert.equal(await target.count(), 1);
  assert.deepEqual(await page.evaluate(() => window.stopObserving()), []);
  await openWorkspace(page, 'alpha');
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  assert.equal(await input.innerText(), '只属于原文件夹的草稿');
});

test('sidebar archive closes every card for the session and preserves other chats across projects', async (t) => {
  const page = await open(t);
  for (let i = 0; i < 2; i++) {
    await row(page, 1).locator('.orca-vault-row-hit').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在新聊天中打开历史', exact: true }).click();
    await page.waitForFunction(
      (count) =>
        [...document.querySelectorAll('[data-tab-id]')].filter((el) => el.textContent.includes('排查任务超时')).length === count,
      i + 1,
    );
  }
  const targetIds = await page
    .locator('[data-tab-id]')
    .filter({ hasText: '排查任务超时' })
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-tab-id')));
  assert.equal(targetIds.length, 2);
  await folder(page, 'beta').locator('[data-sidebar-session="codex:9"] .app-session-hit').click();
  const other = page.locator('[data-tab-id]').filter({ hasText: '测试页面切换' });
  await other.waitFor();
  const entry = folder(page, 'alpha').locator('[data-sidebar-session="codex:1"]');
  await entry.hover();
  await entry.getByRole('button', { name: '会话操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '归档会话', exact: true }).click();
  await entry.waitFor({ state: 'detached' });
  for (const id of targetIds) await page.locator('[data-tab-id="' + id + '"]').waitFor({ state: 'detached' });
  await other.waitFor();
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  await page.locator('[data-toast-undo]').click();
  await entry.waitFor();
  await entry.locator('.app-session-hit').click();
  await page.locator('[data-active-group] [data-tab-id]').filter({ hasText: '排查任务超时' }).waitFor();
  await other.waitFor();
});

test('archiving a running chat can be cancelled, then closes the card using its late thread ID', async (t) => {
  const page = await open(t);
  const input = page.locator('[data-active-group] [data-native-chat-prompt-editor]');
  const send = async (text) => {
    await input.fill(text);
    await input.press('Enter');
  };
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'AppService.Chat' && !window.finishFirstTurn) {
        await new Promise((done) => {
          window.resumeFirstTurn = () => {
            args[1].listener({ resume: { threadId: '01945678-1234-7000-9000-123456789012', filePath: '/test/session.jsonl' } });
          };
          window.finishFirstTurn = () => {
            args[1].listener({ delta: '第一轮结束' });
            done();
          };
        });
        return { usage: { tokens: 10, window: 32000 } };
      }
      return call(method, args, ...rest);
    };
  });
  await send('等待正式编号');
  await page.waitForFunction(() => !!window.finishFirstTurn);
  const live = page.locator('[data-vault-session^="live:"]').first();
  const tabId = await page.locator('[data-active-group] [data-tab-id]').getAttribute('data-tab-id');
  const card = page.locator('[data-tab-id="' + tabId + '"]');
  await live.hover();
  await live.getByRole('button', { name: '归档会话' }).click();
  const confirmation = page.locator('[data-running-close=chat]');
  await confirmation.waitFor();
  await confirmation.getByRole('button', { name: '取消', exact: true }).click();
  await card.waitFor();
  await live.waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('work:session-archive:v1')), null);
  await live.hover();
  await live.getByRole('button', { name: '归档会话' }).click();
  await confirmation.waitFor();
  await page.evaluate(() => window.resumeFirstTurn());
  await confirmation.getByRole('button', { name: '停止并关闭', exact: true }).click();
  await card.waitFor({ state: 'detached' });
  await page.waitForFunction(() =>
    localStorage.getItem('work:session-archive:v1')?.includes('codex:01945678-1234-7000-9000-123456789012'),
  );
  assert.equal(await live.count(), 0);
  assert.equal(await folder(page, 'alpha').locator('[data-sidebar-agent-tab]').count(), 0);
  await page.evaluate(() => window.finishFirstTurn());
  await idle(page);
  assert.equal(await card.count(), 0);
  await folder(page, 'alpha').locator('.app-project-header-wrap').hover();
  await page.getByRole('button', { name: '在 cps-monorepo 中新建会话', exact: true }).click();
  await send('归档后的新对话');
  await live.getByText('归档后的新对话', { exact: true }).waitFor();
  await folder(page, 'alpha').getByRole('button', { name: '归档后的新对话', exact: true }).waitFor();
});
