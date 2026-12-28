import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktop } from './support/desktop.mjs';
import { previewPage } from './support/preview.mjs';

function gitHubDesktop(connected) {
  const call = window.mygo.callWith;
  const subscriptions = new Map();
  window.mygo.on = (name, listener) => {
    subscriptions.set(name, listener);
    return () => subscriptions.delete(name);
  };
  window.emitGitHub = (path) =>
    path ? subscriptions.get('github-inbox-clicked')(path) : subscriptions.get('github-inbox-changed')(true);
  window.opened = [];
  window.open = (...args) => window.opened.push(args);
  window.gitHubCalls = [];
  const project = (path, repository, notifications = false) => {
    const now = Date.now();
    const item = {
      number: 42,
      title: path === '/alpha' ? '修复通知重复显示' : '支持在侧边栏切换项目',
      updatedAt: now - 65000,
      activityAt: connected ? now - 60000 : 0,
      author: 'mira',
      state: 'open',
      head: 'main',
      headSha: 'ab12cd34'.repeat(5),
      merging: false,
      base: 'release',
      headRepository: repository,
      localBranches: ['main'],
      review: 'REVIEW_REQUIRED',
      requested: true,
      checks: 'SUCCESS',
      unread: connected,
      version: 'v1',
    };
    const other = {
      ...item,
      requested: false,
      review: '',
      localBranches: [],
      head: 'feature/menu',
      base: 'main',
      unread: false,
      activityAt: 0,
    };
    return {
      path,
      repository,
      notifications,
      notificationProblem: '',
      viewer: 'alex',
      syncing: false,
      syncedAt: now,
      nextSync: now + 120000,
      more: false,
      problem: '',
      pulls: [
        item,
        {
          ...other,
          number: 40,
          title: '改进窄窗口中较长的仓库与分支名称的布局和可读性',
          state: 'draft',
          author: 'kai',
          headRepository: 'github.com/kai/app',
          checks: 'PENDING',
          updatedAt: now - 500000,
        },
        { ...other, number: 39, title: '补充开发说明', state: 'merged', review: 'APPROVED', updatedAt: now - 3600000 },
        { ...other, number: 30, title: '回退旧的命令菜单', state: 'closed', checks: '', updatedAt: now - 90000000 },
      ],
    };
  };
  const data = (window.gitHubData = connected
    ? {
        '/alpha': project('/alpha', 'github.com/team/alpha'),
        '/beta': project('/beta', 'github.com/team/beta'),
      }
    : {});
  window.mygo.callWith = async (method, args, options) => {
    if (!method.includes('GitHub')) return call(method, args, options);
    window.gitHubCalls.push([method, ...args]);
    const [path, previous, repo, notifications] = args;
    switch (method) {
      case 'AppService.ListGitHubProjects':
        return structuredClone(Object.values(data));
      case 'AppService.GitHubRemotes':
        return path === '/alpha'
          ? [
              { name: 'origin', repository: 'github.com/team/alpha' },
              { name: 'upstream', repository: 'github.com/org/alpha' },
            ]
          : [];
      case 'AppService.SetGitHubProject': {
        if ((data[path]?.repository ?? '') !== previous) throw new Error('项目的 GitHub 关联已变化');
        if (!repo) delete data[path];
        else if (repo === previous) data[path].notifications = notifications;
        else if (!repo.includes('/')) throw new Error('请输入 owner/repo 或 GitHub 仓库地址');
        else data[path] = project(path, repo.startsWith('github.com/') ? repo : 'github.com/' + repo, notifications);
        break;
      }
      case 'AppService.MarkGitHubPulls':
        for (const target of args[0]) {
          const row = data[target.path];
          const item = row.pulls.find((item) => item.number === target.number);
          if (row.repository !== target.repository || item.version !== target.version) throw new Error('PR 不匹配');
          item.unread = !args[1];
          if (item.unread && !item.activityAt) item.activityAt = Date.now();
        }
        break;
      case 'AppService.RefreshGitHubProject':
        data[path].syncing = true;
        break;
      case 'AppService.CheckGitHubMerge':
      case 'AppService.MergeGitHubPull': {
        const [target, methodName, checks, deleteBranch] = args;
        const row = data[target.path];
        const item = row.pulls.find(({ number }) => number === target.number);
        if (
          !row.viewer ||
          row.viewer !== target.viewer ||
          row.repository !== target.repository ||
          item.base !== target.base ||
          item.head !== target.head ||
          item.headRepository !== target.headRepository ||
          item.headSha !== target.headSha ||
          item.state !== 'open'
        )
          throw new Error('PR 信息过期');
        if (window.mergeProblem) throw new Error(window.mergeProblem);
        if (item.review === 'REVIEW_REQUIRED') throw new Error('此 PR 还需要审查批准');
        const methods = window.mergeMethods ?? ['squash', 'merge', 'rebase'];
        const keepBranchReason = item.headRepository !== row.repository ? '来源分支位于其他仓库，Work 会保留该分支。' : '';
        if (method === 'AppService.CheckGitHubMerge') return { methods, checks: item.checks, keepBranchReason };
        if (typeof deleteBranch !== 'boolean' || (deleteBranch && keepBranchReason)) throw new Error('来源分支不可删除');
        if (item.merging || !methods.includes(methodName) || item.checks !== checks) throw new Error('合并请求无效');
        if (window.holdMerge) {
          item.merging = true;
          window.emitGitHub();
          await new Promise((resolve) => {
            window.finishMerge = resolve;
          });
        }
        Object.assign(item, { state: 'merged', unread: false, requested: false, merging: false });
        window.emitGitHub();
        if (deleteBranch && window.holdCleanup) {
          await new Promise((resolve) => {
            window.finishCleanup = resolve;
          });
        }
        const branchWarning = deleteBranch ? (window.branchWarning ?? '') : '';
        return { branchDeleted: deleteBranch && !branchWarning, branchWarning };
      }
      default:
        throw Error(method);
    }
    window.emitGitHub();
  };
}

async function open(t, connected = true) {
  const { page, url } = await previewPage(t);
  const theme = connected ? 'dark' : 'light';
  await page.addInitScript({
    content:
      '(' +
      desktop +
      ')(' +
      JSON.stringify({ theme, agent: 'codex', leftSidebarView: 'workspaces' }) +
      ');(' +
      gitHubDesktop +
      ')(' +
      connected +
      ');',
  });
  await page.goto(url);
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const menu = async (path, name) => {
    await page.locator('[data-project-path="' + path + '"] .app-project-header').click({ button: 'right' });
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  const select = async (field, name) => {
    await page.getByRole('combobox', { name: field }).click();
    await page.getByRole('option', { name, exact: true }).click();
    await page.getByRole('combobox', { name: field }).filter({ hasText: name }).waitFor();
  };
  const capture = async (name) => {
    if (process.env.WORK_GITHUB_SCREENSHOTS)
      await page.screenshot({ path: 'build/github-' + name + '.png', animations: 'disabled' });
  };
  const dialog = page.locator('[data-slot=dialog-content]');
  const activity = page.locator('[data-app-rail-item="activity"]');
  const badge = (project) => page.locator('[data-worktree-card-id="' + project + '"]').getByRole('button', { name: /^查看 PR/ });
  return { page, button, menu, select, capture, dialog, activity, badge };
}

test('项目右键关联 origin、修改通知、手动更换仓库与断开', async (t) => {
  const { page, menu, button, select, capture, badge, dialog } = await open(t, false);
  await menu('/alpha', '连接 GitHub');
  const settings = page.locator('#project-github');
  await settings.getByRole('combobox', { name: 'GitHub 仓库来源' }).filter({ hasText: 'origin · team/alpha' }).waitFor();
  await settings.getByText('gh auth login --hostname github.com --web').waitFor();
  await capture('settings');
  await settings.getByRole('button', { name: '连接 GitHub' }).click();
  await settings.getByText('team/alpha', { exact: true }).waitFor();
  const toggle = page.getByRole('switch', { name: 'GitHub PR 桌面通知' });
  await toggle.click();
  await settings.locator('[role=switch][aria-checked=true]').waitFor();
  await capture('connected');
  await button(/^查看 PR/).click();
  await dialog.getByText('修复通知重复显示').waitFor();
  await capture('light');
  await dialog.getByRole('button', { name: 'GitHub 项目设置' }).click();
  await button('更换仓库').click();
  await select('GitHub 仓库来源', '手动填写仓库');
  const input = page.getByRole('textbox', { name: 'GitHub 仓库地址' });
  await input.fill('invalid');
  await button('保存关联').click();
  await settings
    .getByRole('alert')
    .filter({ hasText: /请输入 owner/ })
    .waitFor();
  await input.fill('other/repo');
  await button('保存关联').click();
  await settings.getByText('other/repo', { exact: true }).waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await button('关闭设置').click();
  await badge('alpha').click();
  await dialog.getByRole('heading', { name: '修复通知重复显示' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await menu('/alpha', '查看 GitHub PR');
  await dialog.getByRole('button', { name: 'GitHub 项目设置' }).click();
  await button('断开关联').click();
  await settings.getByRole('combobox', { name: 'GitHub 仓库来源' }).filter({ hasText: 'origin · team/alpha' }).waitFor();
  await button('关闭设置').click();
  await badge('alpha').waitFor({ state: 'hidden' });
  await menu('/gamma', '连接 GitHub');
  await input.waitFor();
  assert.equal(await input.inputValue(), '');
  assert.deepEqual(await page.evaluate(() => window.gitHubData), {});
});

test('连续切换项目时只保留当前项目的设置，仓库草稿不跨项目残留', async (t) => {
  const { page, menu, capture } = await open(t);
  await menu('/alpha', '项目设置');
  const settings = page.locator('[data-settings-page]');
  const nav = settings.getByRole('navigation', { name: '设置导航' });
  const github = settings.locator('#project-github');
  const icon = settings.locator('#project-icon');
  const address = github.getByRole('textbox', { name: 'GitHub 仓库地址' });
  const search = settings.getByRole('textbox', { name: '搜索设置' });
  await github.getByText('team/alpha', { exact: true }).waitFor();
  await search.fill('main');
  for (const name of ['beta', 'gamma', 'alpha', 'gamma', 'beta']) {
    await nav.getByText(name, { exact: true }).click();
    await settings.getByText('/' + name, { exact: true }).waitFor();
    assert.equal(await github.count(), 1);
    assert.equal(await icon.count(), 1);
    assert.equal(await settings.locator('#repository-source-control-ai').count(), 1);
    assert.equal(await settings.getByRole('heading', { name: '默认工作树基础' }).count(), 1);
    assert.equal(await icon.getByRole('textbox', { name: '最多 2 个字母' }).inputValue(), name.slice(0, 2).toUpperCase());
    assert.equal(await search.inputValue(), 'main');
    if (name === 'gamma') {
      assert.equal(await address.inputValue(), '');
      await address.fill('team/unsaved');
    } else {
      await github.getByText('team/' + name, { exact: true }).waitFor();
      assert.equal(await address.count(), 0);
    }
  }
  await capture('project-switch');
});

test('同号 PR 按项目隔离，源代码控制、搜索、审查、已读及活动跳转保持一致', async (t) => {
  const { page, badge, dialog, button, select, activity, capture } = await open(t);
  const dot = activity.locator('[aria-label="新活动"]');
  await dot.waitFor();
  await badge('alpha').waitFor();
  await badge('beta').waitFor();
  await showSource(page);
  const bar = button('查看项目 GitHub PR');
  assert.equal(await bar.count(), 0);
  await button('更多源代码管理操作').click();
  await page.getByRole('menuitemcheckbox', { name: '显示 GitHub 入口' }).click();
  assert.match(await bar.innerText(), /#42 修复通知重复显示/);
  await capture('sidebar');
  await bar.click();
  await dialog.getByText('team/alpha').waitFor();
  await capture('dark');
  assert.doesNotMatch(await dialog.innerText(), /支持在侧边栏切换项目/);
  assert.equal(
    await dialog.getByRole('link', { name: '在 GitHub 查看全部' }).getAttribute('href'),
    'https://github.com/team/alpha/pulls',
  );
  await select('筛选 GitHub PR', '待我审查');
  const rows = dialog.locator('[data-github-pull]');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /待我审查 · 检查通过/);
  await select('筛选 GitHub PR', '进行中');
  assert.equal(await rows.count(), 2);
  await dialog.getByRole('button', { name: /查看 PR #40/ }).click();
  await dialog.getByRole('heading', { name: /改进窄窗口/ }).waitFor();
  assert.equal(
    await dialog.getByRole('link', { name: '在 GitHub 查看' }).getAttribute('href'),
    'https://github.com/team/alpha/pull/40',
  );
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await button('返回 PR 列表').click();
  const search = dialog.getByRole('textbox', { name: '搜索 GitHub PR' });
  await search.fill('@KAI #40 menu');
  assert.ok((await rows.innerText()).includes('kai/app:feature/menu'));
  await button('将 #40 标为未读').click();
  await button('全部标为已读 (2)').click();
  await button('将 #40 标为未读').waitFor();
  await search.fill('不存在');
  await button('清除筛选').click();
  await button('将 #42 标为未读').waitFor();
  assert.ok(await button('全部已读').isDisabled());
  assert.deepEqual(
    await page.evaluate(() =>
      window.gitHubCalls
        .filter(([method, , read]) => method === 'AppService.MarkGitHubPulls' && read)
        .map(([, targets]) => targets.map(({ path, number }) => [path, number])),
    ),
    [
      [
        ['/alpha', 42],
        ['/alpha', 40],
      ],
    ],
  );
  await button('将 #42 标为未读').click();
  await button('将 #42 标为已读').waitFor();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await badge('alpha').click();
  await dialog.getByRole('heading', { name: '修复通知重复显示' }).waitFor();
  await badge('alpha').locator('[aria-label="未读"]').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await badge('beta').locator('[aria-label="未读"]').waitFor();
  await dot.waitFor();
  await activity.click();
  await button('按状态筛选活动').click();
  await page.getByRole('menuitemradio', { name: 'GitHub PR' }).click();
  await button('未读').click();
  const entries = page.locator('[data-activity-inbox-key^="github:"]');
  assert.equal(await entries.count(), 1);
  assert.ok((await entries.innerText()).includes('team/beta'));
  await capture('activity');
  await entries.click();
  await dot.waitFor({ state: 'hidden' });
  await dialog.getByRole('heading', { name: '支持在侧边栏切换项目' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.opened), []);
});

test('后台事件打开指定项目，限流保留快照，凭证失效清除私有记录', async (t) => {
  const { page, dialog, capture } = await open(t);
  await page.evaluate(() => window.emitGitHub('/beta'));
  await dialog.getByText('team/beta').waitFor();
  const refresh = dialog.getByRole('button', { name: '刷新 GitHub PR' });
  await refresh.click();
  await dialog.getByText(/正在同步/).waitFor();
  assert.equal(await refresh.isDisabled(), true);
  await page.evaluate(() => {
    Object.assign(window.gitHubData['/beta'], { problem: 'GitHub 请求次数已达上限，稍后将自动重试', syncing: false });
    window.emitGitHub();
  });
  await dialog.getByText(/当前显示上次同步的结果/).waitFor();
  await page.setViewportSize({ width: 490, height: 590 });
  await dialog.getByText('支持在侧边栏切换项目').waitFor();
  await capture('narrow');
  assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await page.evaluate(() => {
    Object.assign(window.gitHubData['/beta'], { problem: '找不到仓库或没有访问权限', pulls: [], viewer: '', syncedAt: 0 });
    window.emitGitHub();
  });
  await dialog.getByText('暂时无法读取 PR').waitFor();
  assert.equal(await dialog.locator('[data-github-pull]').count(), 0);
  await dialog.getByRole('button', { name: '检查设置' }).click();
  await page
    .locator('#project-github')
    .getByRole('alert')
    .filter({ hasText: /没有访问权限/ })
    .waitFor();
});

test('活动只提示接入后的变更，搜索后批量已读只影响匹配项目', async (t) => {
  const { page, button, activity } = await open(t);
  await activity.click();
  const entries = page.locator('[data-activity-inbox-key^="github:"]');
  await entries.nth(1).waitFor();
  assert.equal(await entries.count(), 2);
  await button('搜索活动').click();
  const search = page.getByRole('textbox', { name: '搜索活动' });
  await search.fill('alpha');
  assert.equal(await entries.count(), 1);
  await button('全部标为已读').click();
  await page.waitForFunction(() => !window.gitHubData['/alpha'].pulls[0].unread);
  assert.equal(await page.evaluate(() => window.gitHubData['/beta'].pulls[0].unread), true);
  await search.fill('');
  await button('按状态筛选活动').click();
  await page.getByRole('menuitemradio', { name: 'GitHub PR' }).click();
  await entries.nth(3).waitFor();
  assert.equal(await entries.count(), 4);
  await button('全部标为已读').click();
  await activity.locator('[aria-label="新活动"]').waitFor({ state: 'hidden' });
});

test('Git 设置定位到当前项目，公开仓库和空仓库不展示账号专属筛选', async (t) => {
  const { page, button, dialog } = await open(t);
  await page.evaluate(() => {
    Object.assign(window.gitHubData['/alpha'], { viewer: '', pulls: [] });
    window.emitGitHub();
  });
  await page.locator('[data-app-rail-item="account"]').click();
  await page.getByRole('menuitem', { name: /^设置/ }).first().click();
  await page.locator('[data-settings-nav="git"]').click();
  await button(/项目拉取请求/).click();
  await page.locator('#project-github').getByText('team/alpha', { exact: true }).waitFor();
  await button('查看 PR').click();
  await dialog.getByText('暂无进行中的 PR').waitFor();
  await dialog.getByText(/公开访问/).waitFor();
  await dialog.getByRole('combobox', { name: '筛选 GitHub PR' }).click();
  await page.getByRole('option', { name: '未读' }).waitFor();
  assert.equal(await page.getByRole('option', { name: /已关闭|已合并/ }).count(), 0);
  assert.equal(await page.getByRole('option', { name: '待我审查' }).count(), 0);
});

async function readyPull(t, viewer = 'alex') {
  const state = await open(t);
  const { page, button } = state;
  await page.evaluate((viewer) => {
    const project = window.gitHubData['/alpha'];
    project.viewer = viewer;
    Object.assign(project.pulls[0], {
      title: 'build(deps): bump github.com/cloudflare/circl from 1.6.2 to 1.6.3',
      author: 'dependabot[bot]',
      head: 'dependabot/go_modules/github.com/cloudflare/circl-1.6.3',
      base: 'main',
      review: viewer ? 'APPROVED' : '',
      requested: false,
      checks: viewer ? 'SUCCESS' : '',
    });
    window.emitGitHub('/alpha');
  }, viewer);
  const merge = button('合并 PR #42');
  await merge.waitFor();
  const mergeCalls = () => page.evaluate(() => window.gitHubCalls.filter(([method]) => method === 'AppService.MergeGitHubPull'));
  return { ...state, merge, mergeCalls };
}

test('公开访问下合并入口提示登录和刷新，草稿、已合并和已关闭不显示合并入口', async (t) => {
  const { page, merge, button, capture, dialog, mergeCalls } = await readyPull(t, '');
  await dialog.getByText(/公开访问/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /^合并 PR/ }).count(), 1);
  await capture('merge-public');
  await merge.click();
  await page.getByText('gh auth login --hostname github.com --web').waitFor();
  await button('复制命令').waitFor();
  assert.equal(await button('确认合并').count(), 0);
  assert.equal(await page.evaluate(() => window.gitHubCalls.some(([method]) => method.includes('Merge'))), false);
  await capture('merge-login');
  await button('刷新 PR').click();
  await dialog.getByText(/正在同步/).waitFor();
  await page.evaluate(() => {
    Object.assign(window.gitHubData['/alpha'], { viewer: 'alex', syncing: false });
    window.emitGitHub();
  });
  await dialog.getByText(/@alex/).waitFor();
  await merge.click();
  await page.getByRole('menuitem', { name: /创建合并提交/ }).waitFor();
  assert.deepEqual(await mergeCalls(), []);
});

test('切换三种合并方式，取消没有写入，确认只提交一次并联动同一项目的活动与工作树', async (t) => {
  const { page, merge, button, capture, dialog, mergeCalls, badge } = await readyPull(t);
  await capture('merge-ready');
  await merge.click();
  for (const name of ['压缩并合并', '创建合并提交', '变基并合并'])
    await page.getByRole('menuitem', { name: new RegExp(name) }).waitFor();
  await capture('merge-menu');
  await page.getByRole('menuitem', { name: /变基并合并/ }).click();
  await page.getByRole('heading', { name: '变基并合并 PR #42' }).waitFor();
  await page.getByText(/依次重放提交/).waitFor();
  await button('取消').click();
  assert.deepEqual(await mergeCalls(), []);
  await merge.click();
  await page.getByRole('menuitem', { name: /创建合并提交/ }).click();
  const confirmation = page.getByRole('dialog', { name: '创建合并提交 PR #42' });
  await confirmation.getByText('ab12cd34ab12').waitFor();
  assert.match(await confirmation.innerText(), /team\/alpha · @alex/);
  assert.match(await confirmation.innerText(), /circl-1.6.3 → main/);
  const cleanup = confirmation.getByRole('checkbox', { name: '合并后删除远程来源分支' });
  assert.equal(await cleanup.isChecked(), true);
  await confirmation.getByText('保留本地分支和工作树。').waitFor();
  await capture('merge-confirm');
  await page.evaluate(() => {
    window.holdMerge = true;
  });
  await button('确认合并').click();
  await button('合并中…').waitFor();
  assert.ok(await button('合并中…').isDisabled());
  assert.ok(await cleanup.isDisabled());
  await page.keyboard.press('Escape');
  await confirmation.waitFor();
  await page.evaluate(() => window.finishMerge());
  await confirmation.waitFor({ state: 'hidden' });
  await page.getByText(/远程来源分支已删除/).waitFor();
  await dialog.locator('[data-github-pull="42"]').waitFor({ state: 'detached' });
  await merge.waitFor({ state: 'hidden' });
  assert.equal(await dialog.locator('[data-github-pull]').count(), 1);
  assert.deepEqual(await mergeCalls(), [
    [
      'AppService.MergeGitHubPull',
      {
        path: '/alpha',
        repository: 'github.com/team/alpha',
        viewer: 'alex',
        number: 42,
        head: 'dependabot/go_modules/github.com/cloudflare/circl-1.6.3',
        headRepository: 'github.com/team/alpha',
        headSha: 'ab12cd34'.repeat(5),
        base: 'main',
      },
      'merge',
      'SUCCESS',
      true,
    ],
  ]);
  assert.equal(await page.evaluate(() => window.gitHubData['/beta'].pulls[0].state), 'open');
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await badge('alpha').waitFor({ state: 'hidden' });
  await badge('beta').waitFor();
  assert.deepEqual(await page.evaluate(() => window.opened), []);
});

test('可在本次合并中取消删除远程来源分支', async (t) => {
  const { page, merge, button, mergeCalls } = await readyPull(t);
  await merge.click();
  await page.getByRole('menuitem', { name: /压缩并合并/ }).click();
  const cleanup = page.getByRole('checkbox', { name: '合并后删除远程来源分支' });
  await cleanup.click();
  assert.equal(await cleanup.isChecked(), false);
  await button('确认合并').click();
  await button('确认合并').waitFor({ state: 'hidden' });
  assert.deepEqual(
    (await mergeCalls()).map((call) => call.slice(2)),
    [['squash', 'SUCCESS', false]],
  );
  assert.equal(await page.getByText(/远程来源分支已删除/).count(), 0);
});

test('来源仓库变化时使原确认失效，跨仓库 PR 可合并且不会请求删除分支', async (t) => {
  const { page, merge, button, mergeCalls, capture } = await readyPull(t);
  await merge.click();
  await page.getByRole('menuitem', { name: /变基并合并/ }).click();
  await page.getByRole('checkbox', { name: '合并后删除远程来源分支' }).waitFor();
  await page.evaluate(() => {
    window.gitHubData['/alpha'].pulls[0].headRepository = 'github.com/fork/alpha';
    window.emitGitHub();
  });
  await page
    .getByRole('alert')
    .filter({ hasText: /已变化/ })
    .waitFor();
  assert.equal(await button('确认合并').count(), 0);
  await button('取消').click();
  await merge.click();
  await page.getByRole('menuitem', { name: /变基并合并/ }).click();
  await page.getByText(/来源分支位于其他仓库/).waitFor();
  assert.equal(await page.getByRole('checkbox', { name: '合并后删除远程来源分支' }).count(), 0);
  await capture('merge-fork');
  await button('确认合并').click();
  await button('确认合并').waitFor({ state: 'hidden' });
  assert.deepEqual(
    (await mergeCalls()).map((call) => call.slice(2)),
    [['rebase', 'SUCCESS', false]],
  );
});

test('合并已成功但远程来源分支出现新提交时，显示独立提示并禁止重复合并', async (t) => {
  const { page, merge, button, mergeCalls, capture } = await readyPull(t);
  await page.evaluate(() => {
    window.holdCleanup = true;
    window.branchWarning = '远程来源分支已有新提交，已保留该分支。';
  });
  await merge.click();
  await page.getByRole('menuitem', { name: /压缩并合并/ }).click();
  await button('确认合并').click();
  const done = page.getByRole('dialog', { name: 'PR #42 已合并' });
  await done
    .getByRole('status')
    .filter({ hasText: /正在检查远程来源分支/ })
    .waitFor();
  assert.equal(await button('清理分支中…').isDisabled(), true);
  await page.evaluate(() => window.finishCleanup());
  await done
    .getByRole('alert')
    .filter({ hasText: /已有新提交/ })
    .waitFor();
  assert.equal(await button('确认合并').count(), 0);
  assert.equal(await done.getByRole('button', { name: '刷新 PR' }).count(), 0);
  assert.equal(
    await done.getByRole('link', { name: '在 GitHub 查看' }).getAttribute('href'),
    'https://github.com/team/alpha/pull/42',
  );
  await capture('merge-branch-retained');
  await button('完成').click();
  await done.waitFor({ state: 'hidden' });
  assert.equal(await merge.count(), 0);
  assert.equal((await mergeCalls()).length, 1);
});

test('遵守合并方式限制，提示 CI，提交或账号变化时使已打开的确认失效', async (t) => {
  const { page, merge, button, capture, mergeCalls } = await readyPull(t);
  await page.setViewportSize({ width: 420, height: 565 });
  await page.evaluate(() => {
    window.mergeMethods = ['squash'];
    window.gitHubData['/alpha'].pulls[0].checks = 'FAILURE';
    window.emitGitHub();
  });
  await page
    .locator('[data-github-pull="42"]')
    .getByText(/检查失败/)
    .filter({ visible: true })
    .waitFor();
  await capture('merge-narrow');
  await merge.click();
  await page.getByRole('menuitem', { name: /压缩并合并/ }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: /创建合并提交|变基并合并/ }).count(), 0);
  await page.getByRole('menuitem', { name: /压缩并合并/ }).click();
  await page.getByText(/检查失败，合并前/).waitFor();
  const confirmation = page.getByRole('dialog', { name: '压缩并合并 PR #42' });
  await capture('merge-warning');
  assert.ok(await confirmation.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.evaluate(() => {
    window.gitHubData['/alpha'].pulls[0].headSha = '9'.repeat(40);
    window.emitGitHub();
  });
  await confirmation
    .getByRole('alert')
    .filter({ hasText: /已变化/ })
    .waitFor();
  assert.equal(await button('确认合并').count(), 0);
  await button('取消').click();
  await merge.click();
  await page.getByRole('menuitem', { name: /压缩并合并/ }).click();
  await confirmation.getByText('999999999999').waitFor();
  await page.evaluate(() => {
    window.gitHubData['/alpha'].viewer = 'someone-else';
    window.emitGitHub();
  });
  await confirmation
    .getByRole('alert')
    .filter({ hasText: /已变化/ })
    .waitFor();
  assert.deepEqual(await mergeCalls(), []);
});

test('合并条件未满足可查看原因，写入被拒绝时保留 PR 和刷新入口', async (t) => {
  const { page, merge, button, mergeCalls, capture } = await readyPull(t);
  await page.evaluate(() => {
    window.mergeProblem = '当前 GitHub 账号没有此仓库的合并权限';
  });
  await merge.click();
  await page
    .getByRole('alert')
    .filter({ hasText: /没有此仓库的合并权限/ })
    .waitFor();
  assert.equal(await page.getByRole('menuitem', { name: /压缩并合并/ }).count(), 0);
  await capture('merge-blocked');
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    window.mergeProblem = '';
  });
  await merge.click();
  await page.getByRole('menuitem', { name: /变基并合并/ }).click();
  assert.equal(
    await page.evaluate(() => window.gitHubCalls.filter(([method]) => method === 'AppService.CheckGitHubMerge').length),
    2,
  );
  await page.evaluate(() => {
    window.mergeProblem = 'PR 的提交、分支或状态已变化，请刷新后重新确认';
  });
  await button('确认合并').click();
  await page
    .getByRole('alert')
    .filter({ hasText: /请刷新后重新确认/ })
    .waitFor();
  assert.equal((await mergeCalls()).length, 1);
  assert.equal(await button('确认合并').count(), 0);
  await button('刷新 PR').click();
  await merge.waitFor();
  assert.equal(await page.evaluate(() => window.gitHubData['/alpha'].pulls[0].state), 'open');
});

async function showSource(page) {
  const panel = page.locator('[data-source-control-panel]');
  if (!(await panel.isVisible())) await page.locator('[data-activity-item-id="changes"]').click();
  await panel.getByRole('button', { name: '更多源代码管理操作' }).waitFor();
  return panel;
}

test('未关联项目默认隐藏 GitHub 入口，手动显示只对当前项目生效且重载后保留', async (t) => {
  const { page, menu, button, select, capture } = await open(t, false);
  const panel = await showSource(page);
  const connect = panel.getByRole('button', { name: '连接 GitHub' });
  const toggle = page.getByRole('menuitemcheckbox', { name: '显示 GitHub 入口' });
  const more = button('更多源代码管理操作');
  assert.equal(await connect.count(), 0);
  await capture('visibility-hidden');
  await more.click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await capture('visibility-menu');
  await toggle.click();
  await connect.waitFor();
  await page.locator('[data-worktree-card-id="beta"]').click();
  await page.locator('[data-sidebar-active-path="/beta"]').waitFor();
  await showSource(page);
  assert.equal(await connect.count(), 0);
  await page.locator('[data-worktree-card-id="alpha"]').click();
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  await showSource(page);
  await connect.waitFor();
  assert.deepEqual(
    await page.evaluate(() => window.gitHubCalls.filter(([method]) => method !== 'AppService.ListGitHubProjects')),
    [],
  );
  await page.reload();
  await page.locator('[data-sidebar-active-path="/alpha"]').waitFor();
  await showSource(page);
  await connect.waitFor();
  await more.click();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await toggle.click();
  await connect.waitFor({ state: 'hidden' });
  await menu('/alpha', '项目设置');
  const label = '源代码管理中的 GitHub 入口';
  await page
    .getByRole('combobox', { name: label })
    .filter({ hasText: /^隐藏$/ })
    .waitFor();
  await select(label, '默认（隐藏）');
  await capture('visibility-project');
  await button('关闭设置').click();
  await showSource(page);
  await connect.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.gitHubData), {});
});

test('已关联项目默认隐藏且保留 PR 和通知，全局连接提示只影响未关联项目', async (t) => {
  const { page, button, select, menu, badge, dialog, capture } = await open(t);
  const panel = await showSource(page);
  const view = button('查看项目 GitHub PR');
  await badge('alpha').waitFor();
  assert.equal(await view.count(), 0);
  const label = '源代码管理中的 GitHub 入口';
  await menu('/alpha', '项目设置');
  await page.getByRole('combobox', { name: label }).filter({ hasText: '默认（隐藏）' }).waitFor();
  await capture('visibility-connected');
  await page.locator('[data-settings-nav="git"]').click();
  const prompt = page.getByRole('switch', { name: '未关联时显示「连接 GitHub」' });
  assert.equal(await prompt.getAttribute('aria-checked'), 'false');
  await capture('visibility-global');
  await prompt.click();
  assert.equal(await prompt.getAttribute('aria-checked'), 'true');
  await button('关闭设置').click();
  await showSource(page);
  assert.equal(await view.count(), 0);
  await page.evaluate(() => {
    window.gitHubData['/alpha'].notifications = true;
    window.emitGitHub();
  });
  await badge('alpha').waitFor();
  await menu('/alpha', '查看 GitHub PR');
  await dialog.getByText('修复通知重复显示').waitFor();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await page.evaluate(() => window.gitHubData['/alpha'].notifications), true);
  assert.equal(await page.evaluate(() => window.gitHubCalls.some(([m]) => m === 'AppService.SetGitHubProject')), false);
  await page.locator('[data-worktree-card-id="gamma"]').click();
  await page.locator('[data-sidebar-active-path="/gamma"]').waitFor();
  await showSource(page);
  const connect = panel.getByRole('button', { name: '连接 GitHub' });
  await connect.click();
  await page.getByRole('combobox', { name: label }).filter({ hasText: '默认（显示）' }).waitFor();
  await select(label, '隐藏');
  await button('关闭设置').click();
  await showSource(page);
  assert.equal(await connect.count(), 0);
  await menu('/gamma', '项目设置');
  await select(label, '默认（显示）');
  await button('关闭设置').click();
  await showSource(page);
  await connect.waitFor();
});
