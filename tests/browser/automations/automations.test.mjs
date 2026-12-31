// WebKit preview with a per-page, in-memory scheduler. Never call a real project or agent.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

function desktop({ theme, empty, pipeline }) {
  if (window.top !== window) return;
  localStorage.setItem('work-shell-preferences', JSON.stringify({ theme }));
  const project = { path: '/example/chat', branch: 'main', name: 'chat' };
  const workspace = { ...project, recent: [project], files: [], branches: [], changes: [], detached: false };
  const now = Date.now();
  const makeTask = (id, name, enabled = true) => ({
    id,
    revision: 1,
    updatedAt: now,
    createdAt: now,
    lastRunAt: 0,
    nextRunAt: now + 3600000,
    runCount: 0,
    config: {
      name,
      prompt: '核对最近的更改',
      projectPath: project.path,
      workspaceMode: 'existing',
      workspacePath: project.path,
      enabled,
      baseBranch: '',
      setupHash: '',
      agent: 'pi',
      surface: 'chat',
      model: '',
      effort: '',
      fast: false,
      allowEdits: false,
      extraAgentArgs: '',
      reuseSession: false,
      rule: 'FREQ=DAILY;BYHOUR=16;BYMINUTE=30',
      timezone: 'Asia/Shanghai',
      missedRunGraceMinutes: 180,
      precheck: '',
      precheckTimeoutSeconds: 60,
    },
  });
  const tasks = empty
    ? []
    : [makeTask('alpha', 'Alpha 每日审查'), makeTask('beta', 'Beta 每日审查'), makeTask('gamma', 'Gamma', false)];
  const makeRun = (task, number, status, createdAt, rerunOf = '') => ({
    ...task.config,
    id: task.id + number,
    automationId: task.id,
    number,
    trigger: 'manual',
    status,
    scheduledFor: createdAt,
    createdAt,
    startedAt: createdAt,
    completedAt: status === 'pending' ? 0 : createdAt + 10,
    error: status === 'dispatch_failed' ? '测试失败' : '',
    branch: 'main',
    worktreeId: '',
    tokens: 42,
    rerunOf,
    reusedFrom: '',
  });
  const runs = empty
    ? []
    : [makeRun(tasks[0], 2, 'dispatch_failed', now - 3600000), makeRun(tasks[0], 1, 'completed', now - 86400000)];
  window.writes = [];
  const manifest = {
    key: 'local.build-center',
    name: '构建中心',
    hash: 'sample-build-1',
    version: '0.3.0',
    execution: 'trusted-worker',
    main: 'worker.mjs',
    capabilities: ['build:automation', 'storage:own'],
    tasks: [],
    problems: [],
    images: [],
    kinds: ['automationActions', 'panels', 'leftSidebar'],
    items: [
      { kind: 'automationActions', id: 'pipeline', title: '流水线构建', action: 'build.pipeline' },
      {
        kind: 'panels',
        id: 'pipelines',
        title: '构建中心',
        icon: 'jenkins',
        entry: 'panel.html',
        frame: 'iframe',
        leftSidebarTitle: '构建中心',
      },
    ],
  };
  const buildPlugin = {
    enabled: true,
    trusted: true,
    running: true,
    settings: {},
    grants: [],
    current: { manifest, source: { kind: 'folder', path: '/test/build-center' } },
  };
  const buildState = {
    project: project.path,
    identity: 'test-project',
    epoch: '1',
    installed: [buildPlugin],
    bundles: [],
    catalogs: [],
    logs: [],
    selected: {},
    checked: 0,
    checking: false,
  };
  if (pipeline === 'mixed') {
    const notes = structuredClone(buildPlugin);
    Object.assign(notes.current.manifest, {
      key: 'local.memos',
      name: '便笺',
      hash: 'notes-v1',
      capabilities: ['automation:run'],
      items: [{ kind: 'automationActions', id: 'check', title: '检查便笺', action: 'worker.run' }],
    });
    buildState.installed.push(notes);
  }
  if (pipeline === 'generic') {
    Object.assign(manifest, {
      key: 'local.notes',
      name: '笔记',
      capabilities: ['automation:run'],
      items: [
        { kind: 'automationActions', id: 'check', title: '检查笔记', action: 'worker.run' },
        { kind: 'automationActions', id: 'archive', title: '归档笔记', action: 'worker.run' },
        manifest.items[1],
      ],
    });
    manifest.items[2].title = manifest.items[2].leftSidebarTitle = '笔记';
  }
  window.previews = [];
  window.mygo = {
    on: () => () => {},
    channel: () => () => {},
    async callWith(method, args) {
      if (pipeline) {
        if (method === 'PluginService.List') return structuredClone(buildState);
        if (method === 'PluginService.Methods') return ['storage.get'];
        if (method === 'PluginService.PreviewPluginAutomation') {
          const write = args[0].endsWith('/archive');
          const params = { 目录: '默认目录', ...JSON.parse(args[2]) };
          window.previews.push(params);
          return {
            token: 'action-' + window.previews.length,
            plan: JSON.stringify({ title: write ? '归档' : '检查', impact: write ? '移动文件' : '统计条数', write, params }),
          };
        }
        if (method === 'PluginService.Asset' && pipeline === 'generic')
          return `<button onclick="work.host.call('work.openAutomation',{actionId:'check',draft:{目录:'来自面板'}})">打开自动化</button>`;
        if (method === 'PluginService.Asset')
          return `<main><button onclick="work.host.call('work.openBuildAutomation',{actionId:'pipeline',mode:'build',draft:{target:{kind:'product',key:'dt_cps_mono'},values:{BRANCH:'feature/from-panel',cps_frontend:true}}}).catch(e=>document.querySelector('span').textContent=e.message)">添加到自动化</button><span></span></main>`;
        if (method === 'PluginService.ListBuildPresets') return [{ id: 'sample', name: '前端日常构建' }];
        if (method === 'PluginService.PreviewAutomationBuild') {
          const choice = JSON.parse(args[2]);
          window.previews.push(choice);
          const inspect = choice.mode === 'inspect';
          const draft = choice.draft ?? {
            target: { kind: 'project', key: 'demo' },
            values: { branch: 'feature/review', deploy: true },
          };
          const product = draft.target.kind === 'product';
          const plan = {
            mode: choice.mode,
            job: product ? 'dt_cps_mono' : 'project_demo_main',
            title: product ? 'CPS 主线' : '示例制造',
            draft,
            branch: inspect ? '' : (draft.values.BRANCH ?? draft.values.branch),
            tag: inspect ? '' : 'test-42',
            components: inspect ? [] : ['前端 Web'],
            images: [],
            params: inspect ? {} : draft.values,
            deploy: !inspect && !product,
            source: 'Codex',
            impact: inspect ? '只读查询最新构建' : product ? '仅推送镜像' : '构建后部署至该项目测试环境',
          };
          return { token: 'review-' + window.previews.length, plan: JSON.stringify(plan) };
        }
      }
      if (method === 'RemoteService.WindowHost') return { connected: true, via: 'lan', latency: 5, generation: 1 };
      if (method === 'RemoteService.Call') {
        const [name, params] = args;
        const result = await window.mygo.callWith('AppService.' + name[0].toUpperCase() + name.slice(1), JSON.parse(params));
        return JSON.stringify(result);
      }
      const task = tasks.find((t) => t.id === args?.[0]);
      const run = runs.find((r) => r.id === args?.[0]);
      const action = method.replace('AppService.', '');
      if (
        [
          'SaveAutomation',
          'SavePluginAutomation',
          'SaveBuildAutomation',
          'DeleteAutomation',
          'SetAutomationEnabled',
          'RunAutomation',
          'CancelAutomationRun',
        ].includes(action)
      ) {
        window.writes.push([action, ...structuredClone(args)]);
        if (task && args[1] !== task.revision) throw new Error('过期的任务版本');
      }
      switch (action) {
        case 'SelectWorkspace':
        case 'Workspace':
        case 'WorkspaceDetails':
          return workspace;
        case 'Catalog':
          return {
            models: [
              {
                agent: 'pi',
                value: 'sample',
                label: 'Sample',
                default: true,
                efforts: [],
                defaultEffort: '',
                fast: false,
                contextWindow: 10000,
              },
            ],
            unavailable: [],
          };
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'ListWorktrees':
          return {
            repositoryPath: project.path,
            rootPath: project.path,
            worktrees: [],
            defaultBase: 'refs/heads/main',
            branches: [{ name: 'main', remote: false }],
          };
        case 'PreviewAutomationSetup':
          return { hash: 'sample-hash', command: 'echo init' };
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        case 'AutomationMetrics':
          if (window.blockMetrics) await new Promise((resolve) => (window.releaseMetrics = resolve));
          if (window.failMetrics) throw new Error('暂时无法读取统计');
          return Array.from({ length: 168 }, (_, i) => ({
            id: 'r' + i,
            automationId: 'alpha',
            number: 168 - i,
            at: now - i * 3600000 - 500,
            duration: 1000,
            status: i < 2 ? 'dispatch_failed' : 'completed',
            reason: i < 2 ? '超时' : '',
            tokens: 42,
          }));
        case 'ExportMetrics':
          window.csv = args[1];
          return true;
        case 'ListAutomations':
          if (window.failList) throw new Error('暂时无法读取自动化');
          if (window.latestStatus) runs[0].status = window.latestStatus;
          return structuredClone({ automations: tasks, runs, warning: '' });
        case 'ReadAutomationRun':
          if (window.failRead) throw new Error('读取失败');
          if (window.finishRun === run.id) {
            run.status = 'completed';
            run.completedAt = Date.now();
          }
          return structuredClone({
            run,
            config: tasks.find((t) => t.id === run.automationId).config,
            output: '输出 ' + run.number,
            truncated: false,
            warning: '',
          });
        case 'PreviewAutomationSchedule':
          if (args[0] === 'bad') throw new Error('无效的时间表达式');
          return [now + 3600000];
        case 'SavePluginAutomation':
        case 'SaveBuildAutomation':
        case 'SaveAutomation': {
          const next = task || makeTask('new', args[2].name);
          next.config = args[2];
          if (!task) tasks.push(next);
          else next.revision++;
          return structuredClone(next);
        }
        case 'DeleteAutomation':
          tasks.splice(tasks.indexOf(task), 1);
          return;
        case 'SetAutomationEnabled':
          task.config.enabled = args[2];
          task.revision++;
          return structuredClone(task);
        case 'RunAutomation': {
          const next = makeRun(task, runs.length + 1, 'pending', Date.now(), args[2]);
          runs.unshift(next);
          return structuredClone(next);
        }
        case 'CancelAutomationRun':
          run.status = 'cancelled';
          run.completedAt = Date.now();
          return;
        default:
          return [];
      }
    },
  };
}

async function openPage(t, { theme = 'light', empty = false, remote = false, pipeline = false } = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme, empty, pipeline });
  await page.goto(remote ? url + '?remote=sample&hostName=Office&hostOS=linux' : url);
  await page.locator('[data-app-rail-item="automations"]').click();
  await page.locator('[data-rail-page-count]').waitFor();
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const title = (page, text) => page.getByRole('heading', { name: text, exact: true, level: 1 }).waitFor();
const row = (page, id) => page.locator('[data-automation-row="' + id + '"]');

test('自动化刷新失败保留列表和已读取输出，切换运行不串用旧输出', async (t) => {
  const page = await openPage(t);
  await row(page, 'alpha').waitFor();
  const identity = await row(page, 'alpha').elementHandle();
  await page.evaluate(() => (window.failList = true));
  await button(page, '刷新自动化').click();
  await page.getByText('暂时无法读取自动化', { exact: true }).waitFor();
  assert.equal(await identity.evaluate((el) => el.isConnected), true);
  await page.evaluate(() => (window.failList = false));
  await button(page, '刷新自动化').click();
  await page.getByText('暂时无法读取自动化', { exact: true }).waitFor({ state: 'hidden' });
  await row(page, 'alpha').click();
  await page.locator('[data-automation-all-runs]').click();
  await page.locator('[data-run-row=alpha2]:visible').click();
  await page.getByText('输出 2', { exact: true }).waitFor();
  await page.evaluate(() => (window.failRead = true));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByText(/无法读取完整输出。读取失败/).waitFor();
  assert.equal(await page.getByText('输出 2', { exact: true }).isVisible(), true);
  await page.keyboard.press('j');
  await title(page, '运行 #1');
  await page.getByText(/无法读取完整输出。读取失败/).waitFor();
  assert.equal(await page.getByText('输出 2', { exact: true }).count(), 0);
});

test('automation list, keyboard navigation, history, rerun and cancel', async (t) => {
  const page = await openPage(t);
  assert.equal((await page.locator('[data-rail-page-header]').boundingBox()).height, 44);
  assert.equal((await page.locator('[data-rail-page-toolbar]:visible').boundingBox()).height, 40);
  assert.equal(await page.locator('[data-rail-page-count]').textContent(), '3');
  await button(page, '名称').click();
  await button(page, '名称，升序').click();
  await button(page, '名称，降序').waitFor();
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('textbox', { name: '搜索自动化' });
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await search.fill('不存在');
  await page.locator('[data-empty-state=search-no-match]').waitFor();
  await search.fill('每日');
  await row(page, 'alpha').waitFor();
  await search.press('ArrowDown');
  await search.press('ArrowUp');
  await search.press('Enter');
  await title(page, 'Alpha 每日审查');
  await button(page, '暂停').click();
  await button(page, '恢复').click();
  await button(page, '暂停').waitFor();
  await page.locator('[data-automation-all-runs]').click();
  await title(page, '执行');
  await page.keyboard.press('ArrowDown');
  await page.locator('[data-run-row="alpha1"]:focus').waitFor();
  await page.keyboard.press('ArrowUp');
  await page.locator('[data-run-row="alpha2"]:focus').waitFor();
  await page.keyboard.press('Enter');
  await title(page, '运行 #2');
  await page.keyboard.press('j');
  await title(page, '运行 #1');
  await page.keyboard.press('k');
  await title(page, '运行 #2');
  assert.equal(await button(page, '重新运行').getAttribute('title'), null);
  await button(page, '重新运行').click();
  await title(page, '运行 #3');
  await button(page, '取消运行').click();
  await button(page, '重新运行').waitFor();
  await page.keyboard.press('Escape');
  await title(page, '执行');
  await page.keyboard.press('Escape');
  await title(page, 'Alpha 每日审查');
  await page.keyboard.press('Escape');
  await row(page, 'alpha').waitFor();
  assert.ok(await row(page, 'alpha').evaluate((el) => el === document.activeElement));
  assert.equal(await search.inputValue(), '每日');
  await button(page, '运行').click();
  await page.locator('[data-run-row="alpha3"]:visible').waitFor();
  await page.getByRole('textbox', { name: '搜索运行记录' }).fill('#2');
  await page.locator('[data-run-row="alpha3"]:visible').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.writes), [
    ['SetAutomationEnabled', 'alpha', 1, false],
    ['SetAutomationEnabled', 'alpha', 2, true],
    ['RunAutomation', 'alpha', 3, 'alpha2'],
    ['CancelAutomationRun', 'alpha3'],
  ]);
});

test('automation editor validates the prompt, preserves the draft and saves settings', async (t) => {
  const page = await openPage(t, { empty: true });
  await button(page, '新建自动化').click();
  await page.getByText(/^由 本地 (Mac|Windows|Linux) 存储和调度$/).waitFor();
  const name = page.getByRole('textbox', { name: '自动化名称' });
  await name.fill('自动化草稿');
  for (const label of ['项目', '目标工作区']) {
    assert.equal(await page.getByRole('combobox', { name: label, exact: true }).getAttribute('title'), null);
  }
  await page.locator('[data-automation-prompt] textarea').waitFor({ state: 'attached' });
  await button(page, '创建').click();
  await page.locator('[data-slot=automation-prompt-editor][aria-invalid=true]').waitFor();
  await button(page, '使用模板').click();
  await page.getByRole('button', { name: /每日变更回顾/ }).click();
  await button(page, '继续编辑').click();
  await page.locator('button:focus').filter({ hasText: '使用模板' }).waitFor();
  assert.equal(await name.inputValue(), '自动化草稿');
  await button(page, '使用模板').click();
  await page.getByRole('button', { name: /每日变更回顾/ }).click();
  await button(page, '使用模板').click();
  assert.equal(await name.inputValue(), '每日变更回顾');
  await page.getByRole('radio', { name: '终端', exact: true }).click();
  await page.getByRole('textbox', { name: '参数', exact: true }).waitFor();
  await page.getByRole('radio', { name: '聊天', exact: true }).click();
  await page.getByRole('radio', { name: '复用' }).click();
  await button(page, '创建').click();
  await row(page, 'new').click();
  await button(page, '编辑').click();
  assert.equal(await button(page, '保存更改').isDisabled(), true);
  await name.fill('已改名');
  await name.press('Meta+s');
  await title(page, '已改名');
  const writes = await page.evaluate(() => window.writes);
  assert.equal(writes.length, 2);
  assert.equal(writes[0][3].rule, 'FREQ=DAILY;BYHOUR=16;BYMINUTE=30');
  assert.equal(writes[0][3].reuseSession, true);
  assert.equal(writes[1][3].name, '已改名');
});

test('dark narrow layout, filter, sticky first column and delete confirmation', async (t) => {
  const page = await openPage(t, { theme: 'dark' });
  await page.setViewportSize({ width: 570, height: 720 });
  const field = page.getByRole('textbox', { name: '搜索自动化' });
  await button(page, '搜索自动化').click();
  await field.fill('Beta');
  await row(page, 'alpha').waitFor({ state: 'hidden' });
  await field.press('Escape');
  await field.press('Escape');
  await field.waitFor({ state: 'hidden' });
  const bounds = await row(page, 'alpha').evaluate((el) => {
    const list = el.closest('.overflow-auto');
    const before = el.firstElementChild.getBoundingClientRect().left;
    list.scrollLeft = list.scrollWidth;
    return [list.scrollLeft, before, el.firstElementChild.getBoundingClientRect().left];
  });
  assert.ok(bounds[0] > 0);
  assert.equal(bounds[1], bounds[2]);
  await button(page, '筛选条件').click();
  await page.getByRole('menuitem', { name: '状态', exact: true }).hover();
  await page.getByRole('menuitemradio', { name: '已暂停' }).click();
  await row(page, 'alpha').waitFor({ state: 'hidden' });
  await button(page, '移除 状态 筛选器').click();
  await button(page, 'Gamma 的更多操作').click();
  await page.getByRole('menuitem', { name: '删除' }).click();
  await page.getByRole('dialog', { name: /删除.*Gamma/ }).waitFor();
  await page.getByRole('checkbox', { name: '不再询问' }).click();
  await button(page, '取消').click();
  await row(page, 'gamma').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除' }).click();
  await page.getByRole('checkbox', { name: '不再询问' }).click();
  await button(page, '删除').click();
  await row(page, 'gamma').waitFor({ state: 'hidden' });
  await row(page, 'beta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除' }).click();
  await row(page, 'beta').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.writes), [
    ['DeleteAutomation', 'gamma', 1],
    ['DeleteAutomation', 'beta', 1],
  ]);
});

test('native titles add context, and unavailable output leaves run navigation and retry accessible', async (t) => {
  const page = await openPage(t);
  const heading = page.locator('[data-automations-page-title]');
  const refresh = button(page, '刷新自动化');
  assert.equal(await heading.getAttribute('title'), null);
  assert.equal(await refresh.getAttribute('aria-label'), '刷新自动化');
  assert.equal(await refresh.getAttribute('title'), null);
  const project = row(page, 'alpha').getByText('chat', { exact: true });
  await project.hover();
  assert.equal(await project.getAttribute('title'), '/example/chat');
  assert.equal(await page.getByRole('tooltip').count(), 0);
  await button(page, '运行').click();
  const run = page.locator('[data-run-row="alpha1"]:visible');
  assert.equal(await run.getByText('Alpha 每日审查').getAttribute('title'), null);
  assert.deepEqual(
    await run
      .locator('[title]')
      .evaluateAll((elements) => elements.filter((el) => el.title === el.textContent).map((el) => el.textContent)),
    [],
  );
  await page.evaluate(() => {
    window.failRead = true;
  });
  await run.click();
  await page.getByRole('alert').filter({ hasText: '读取失败' }).waitFor();
  await button(page, '返回运行').waitFor();
  assert.equal(await button(page, '更新的运行').getAttribute('aria-keyshortcuts'), 'K');
  await page.evaluate(() => {
    window.failRead = false;
  });
  await button(page, '重试').click();
  await page.getByText('输出 1', { exact: true }).waitFor();
  await button(page, '返回运行').click();
  await run.waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), []);
});

test('narrow task actions, workspace setup consent, schedule validation and discarding changes', async (t) => {
  const page = await openPage(t);
  await page.setViewportSize({ width: 570, height: 720 });
  await row(page, 'beta').click();
  await button(page, '自动化操作').click();
  await page.getByRole('menuitem', { name: '编辑' }).click();
  await page.getByRole('radio', { name: '新运行', exact: true }).click();
  const allow = page.getByRole('checkbox', { name: '为每个新工作区运行初始化脚本' });
  await button(page, '高级').click();
  assert.equal(await allow.isChecked(), false);
  await allow.click();
  await page.getByRole('radio', { name: '工作树', exact: true }).click();
  assert.ok(await button(page, '保存更改').isDisabled());
  await page.getByRole('combobox', { name: '节奏' }).click();
  await page.getByRole('option', { name: '自定义 cron' }).click();
  const rule = page.getByRole('textbox', { name: 'Cron 或 RRULE 表达式' });
  await rule.fill('bad');
  await page.getByRole('alert').filter({ hasText: '无效的时间表达式' }).waitFor();
  await button(page, '保存更改').click();
  await page.locator('input[aria-invalid=true]:focus').waitFor();
  await button(page, '取消').click();
  await button(page, '放弃').click();
  await title(page, 'Beta 每日审查');
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await button(page, '立即运行').click();
  await title(page, '运行 #3');
  assert.deepEqual(await page.evaluate(() => window.writes), [['RunAutomation', 'beta', 1, '']]);
});

test('a paired remote window can edit and run its scheduler without a feature grant', async (t) => {
  const page = await openPage(t, { remote: true });
  const main = page.getByRole('main', { name: '自动化' });
  await main.getByText('Office', { exact: true }).waitFor();
  assert.equal(await button(main, '新建自动化').count(), 1);
  assert.equal(await button(main, 'Alpha 每日审查 的更多操作').count(), 1);
  await page.getByRole('textbox', { name: '搜索自动化' }).fill('office');
  await row(page, 'alpha').click();
  await title(page, 'Alpha 每日审查');
  assert.equal(await button(main, '立即运行').count(), 1);
  assert.equal(await button(main, '编辑').count(), 1);
  assert.ok((await main.getByText('Office', { exact: true }).count()) > 0);
  await page.locator('[data-recent-run="alpha1"]').click();
  await main.getByText('输出 1', { exact: true }).waitFor();
  await button(main, '重新运行').click();
  await page.waitForFunction(() => window.writes.length > 0);
  assert.deepEqual(await page.evaluate(() => window.writes), [['RunAutomation', 'alpha', 1, 'alpha1']]);
});
test('远程主机标识贯穿编辑、保存失败重试、回读和运行', async (t) => {
  const page = await openPage(t, { remote: true });
  await row(page, 'beta').click();
  await page.evaluate(() => {
    const call = window.mygo.callWith;
    window.remoteCalls = [];
    window.mygo.callWith = async (method, args, ...rest) => {
      if (method === 'RemoteService.Call') {
        const name = args[0];
        const fail = name === 'saveAutomation' && !window.remoteCalls.includes(name);
        window.remoteCalls.push(name);
        if (fail) throw new Error('主机连接中断');
        if (name === 'listAutomations' && window.remoteCalls.includes('saveAutomation') && !window.releaseList) {
          await new Promise((resolve) => {
            window.releaseList = resolve;
          });
        }
      }
      return call(method, args, ...rest);
    };
  });
  await button(page, '编辑').click();
  const editor = page.getByRole('dialog');
  await editor.getByText('Office', { exact: true }).waitFor();
  await editor.getByText('由 Office 存储和调度').waitFor();
  await editor.getByText(/^下次 /).waitFor();
  const name = editor.getByLabel('自动化名称');
  await name.fill('Office 周报');
  await button(editor, '保存更改').click();
  await editor.getByRole('alert').filter({ hasText: '主机连接中断' }).waitFor();
  assert.equal(await name.inputValue(), 'Office 周报');
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await button(editor, '保存更改').click();
  await page.waitForFunction(() => !!window.releaseList);
  await title(page, 'Office 周报');
  await button(page, '编辑').click();
  assert.equal(await name.inputValue(), 'Office 周报');
  await page.evaluate(() => window.releaseList());
  await editor.getByText('由 Office 存储和调度').waitFor();
  await button(editor, '取消').click();
  await button(page, '立即运行').click();
  await title(page, '运行 #3');
  await page.getByText('输出 3', { exact: true }).waitFor();
  await button(page, '取消运行').waitFor();
  await page.evaluate(() => {
    window.finishRun = 'beta3';
  });
  await button(page, '重新运行').waitFor();
  const { remoteCalls, writes } = await page.evaluate(() => ({ remoteCalls: window.remoteCalls, writes: window.writes }));
  for (const name of ['previewAutomationSchedule', 'listAutomations', 'saveAutomation', 'runAutomation', 'readAutomationRun']) {
    assert.ok(remoteCalls.includes(name), name);
  }
  assert.deepEqual(
    writes.map((write) => write.slice(0, 3)),
    [
      ['SaveAutomation', 'beta', 1],
      ['RunAutomation', 'beta', 2],
    ],
  );
});
test('运行分析跨越明细上限并导出 CSV', async (t) => {
  const page = await openPage(t, { theme: 'dark' });
  await row(page, 'alpha').click();
  const panel = page.getByRole('region', { name: '运行分析' });
  await panel.getByText(/共 168 次/).waitFor();
  await panel.getByText('连续失败 2 次').waitFor();
  await panel.getByText('导出 CSV').click();
  await page.waitForFunction(() => !!window.csv);
  assert.equal(await page.evaluate(() => window.csv.split('\r\n').length), 169);
});

test('运行分析刷新和暂时失败保留对比选择与统计', async (t) => {
  const page = await openPage(t);
  await row(page, 'alpha').click();
  const panel = page.getByRole('region', { name: '运行分析' });
  await panel.getByText(/共 168 次/).waitFor();
  const comparison = panel.getByRole('combobox', { name: '对比运行 1' });
  await comparison.click();
  await page
    .getByRole('option')
    .filter({ hasText: /^#166 ·/ })
    .click();
  const chosen = await comparison.innerText();
  const identity = await panel.elementHandle();
  await page.evaluate(() => {
    window.latestStatus = 'completed';
    window.blockMetrics = true;
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => !!window.releaseMetrics);
  assert.equal(await identity.evaluate((el) => el.isConnected), true);
  assert.equal(await comparison.innerText(), chosen);
  await page.evaluate(() => {
    window.failMetrics = true;
    window.releaseMetrics();
  });
  await panel.getByRole('alert').filter({ hasText: '暂时无法读取统计' }).waitFor();
  assert.equal(await comparison.innerText(), chosen);
  await page.evaluate(() => {
    window.blockMetrics = false;
    window.failMetrics = false;
  });
  await panel.getByRole('button', { name: '重试' }).click();
  await panel.getByRole('alert').filter({ hasText: '暂时无法读取统计' }).waitFor({ state: 'hidden' });
  assert.equal(await identity.evaluate((el) => el.isConnected), true);
  assert.equal(await comparison.innerText(), chosen);
});

test('pipeline schedules default to authorized, hide AI fields and preserve the checked snapshot', async (t) => {
  const page = await openPage(t, { pipeline: true });
  await button(page, '新建流水线自动化').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('自动化名称').fill('每日前端构建');
  assert.equal(await dialog.locator('[data-slot=automation-prompt-editor]').count(), 0);
  await dialog.getByRole('combobox', { name: '常用流水线' }).click();
  await page.getByRole('option', { name: '前端日常构建' }).click();
  await dialog.getByText('feature/review', { exact: true }).waitFor();
  const save = button(dialog, '创建');
  assert.equal(await dialog.getByRole('checkbox', { name: /允许|我确认/ }).count(), 0);
  await save.click({ trial: true });
  await button(dialog, '重新核对').click();
  await save.click();
  await dialog.waitFor({ state: 'hidden' });
  const writes = await page.evaluate(() => window.writes);
  assert.equal(writes.length, 1);
  const [method, id, revision, config, token, approved, deploy] = writes[0];
  assert.deepEqual([method, id, revision, token, approved, deploy], ['SaveBuildAutomation', '', 0, 'review-2', true, true]);
  assert.equal(config.surface, 'build');
  assert.equal(config.model, '');
  assert.equal(config.prompt, '');
  assert.equal(JSON.parse(config.buildPlan).params.branch, 'feature/review');
  await row(page, 'new').click();
  assert.ok(await button(page, '立即运行').isEnabled());
  await page.getByText('project_demo_main', { exact: true }).waitFor();
});

test('pipeline read-only inspection validates automatically and can be saved in a narrow editor', async (t) => {
  const page = await openPage(t, { theme: 'dark', pipeline: true });
  await page.setViewportSize({ width: 490, height: 715 });
  await button(page, '新建流水线自动化').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('自动化名称').fill('巡检');
  await dialog.getByRole('combobox', { name: '常用流水线' }).click();
  await page.getByRole('option', { name: '前端日常构建' }).click();
  await dialog.getByText('只读巡检', { exact: true }).click();
  await dialog.getByText('只读查询最新构建').waitFor();
  assert.equal(await dialog.getByRole('checkbox', { name: /自动部署/ }).count(), 0);
  await button(dialog, '创建').click({ trial: true });
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await button(dialog, '创建').click();
  await dialog.waitFor({ state: 'hidden' });
  const [[method, , , cfg, , , deploy]] = await page.evaluate(() => window.writes);
  assert.equal(method, 'SaveBuildAutomation');
  assert.equal(JSON.parse(cfg.buildPlan).mode, 'inspect');
  assert.equal(deploy, false);
});

test('pipeline action runs only after success and leaves the agent task intact', async (t) => {
  const page = await openPage(t, { pipeline: true });
  await row(page, 'alpha').click();
  await button(page, '编辑').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: '任务成功后执行' }).click();
  await page.getByRole('option', { name: /流水线构建/ }).click();
  await dialog.getByRole('combobox', { name: '常用流水线' }).click();
  await page.getByRole('option', { name: '前端日常构建' }).click();
  await button(dialog, '保存更改').click();
  await dialog.waitFor({ state: 'hidden' });
  const [[method, id, , cfg]] = await page.evaluate(() => window.writes);
  assert.deepEqual(
    [method, id, cfg.pluginAction, cfg.agent, cfg.surface, cfg.prompt, cfg.retries],
    ['SaveBuildAutomation', 'alpha', 'local.build-center/pipeline', 'pi', 'chat', '核对最近的更改', 0],
  );
});

test('pipeline panel opens only an editable draft with the selected branch', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', empty: true, pipeline: true });
  await page.goto(url);
  await page.getByRole('button', { name: '构建中心', exact: true }).first().click();
  await page.frameLocator('iframe').first().getByText('添加到自动化').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('feature/from-panel', { exact: true }).waitFor();
  await button(dialog, '创建').click({ trial: true });
  assert.equal(await dialog.getByRole('checkbox', { name: /允许|我确认/ }).count(), 0);
  assert.equal((await page.evaluate(() => window.writes)).length, 0);
});

test('generic plugin schedule automatically validates edited parameters before direct saving', async (t) => {
  const page = await openPage(t, { pipeline: 'generic' });
  await button(page, '新建插件自动化').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('自动化名称').fill('巡检');
  const save = button(dialog, '创建');
  await dialog.getByLabel('目录', { exact: true }).fill('客户资料');
  await dialog.getByText('目录 = 客户资料', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('checkbox', { name: /允许|我确认/ }).count(), 0);
  await save.click();
  await dialog.waitFor({ state: 'hidden' });
  const [[method, , , cfg, token, approved, write]] = await page.evaluate(() => window.writes);
  assert.deepEqual(
    [method, cfg.pluginAction, cfg.surface, cfg.agent, cfg.prompt, token, approved, write],
    ['SavePluginAutomation', 'local.notes/check', 'plugin', 'plugin', '', token, true, false],
  );
  assert.match(token, /^action-\d+$/);
  assert.equal(JSON.parse(cfg.pluginPlan).params.目录, '客户资料');
});
test('generic plugin after success defaults to authorized without extra write consent', async (t) => {
  const page = await openPage(t, { pipeline: 'generic' });
  await row(page, 'alpha').click();
  await button(page, '编辑').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: '任务成功后执行' }).click();
  await page.getByRole('option', { name: /归档笔记/ }).click();
  await button(dialog, '保存更改').click();
  await dialog.waitFor({ state: 'hidden' });
  const [[method, id, , cfg, , , write]] = await page.evaluate(() => window.writes);
  assert.deepEqual(
    [method, id, cfg.pluginAction, cfg.surface, write],
    ['SavePluginAutomation', 'alpha', 'local.notes/archive', 'chat', true],
  );
});
test('generic plugin panel opens an editable draft without saving', async (t) => {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { theme: 'light', empty: true, pipeline: 'generic' });
  await page.goto(url);
  await button(page, '笔记').first().click();
  await page.frameLocator('iframe').first().getByText('打开自动化').click();
  await page.getByRole('dialog').getByText('目录 = 来自面板').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), []);
});

test('mixed plugins switch between pipeline and generic actions with fresh validation and parameters', async (t) => {
  const page = await openPage(t, { pipeline: 'mixed' });
  await button(page, '新建插件自动化').click();
  const dialog = page.getByRole('dialog');
  const select = dialog.getByRole('combobox', { name: '插件动作' });
  const save = button(dialog, '创建');
  await dialog.getByLabel('自动化名称').fill('切换测试');
  await save.click({ trial: true });
  assert.ok(await save.isEnabled());
  await select.click();
  await page.getByRole('option', { name: /流水线构建/ }).click();
  assert.ok(await save.isDisabled());
  await dialog.getByRole('combobox', { name: '常用流水线' }).click();
  await page.getByRole('option', { name: '前端日常构建' }).click();
  await save.click({ trial: true });
  await select.click();
  await page.getByRole('option', { name: /检查便笺/ }).click();
  await dialog.getByLabel('目录', { exact: true }).waitFor();
  await save.click({ trial: true });
  await save.click();
  await dialog.waitFor({ state: 'hidden' });
  const [[method, , , cfg]] = await page.evaluate(() => window.writes);
  assert.deepEqual(
    [method, cfg.pluginAction, cfg.agent, cfg.surface, cfg.buildPlan],
    ['SavePluginAutomation', 'local.memos/check', 'plugin', 'plugin', ''],
  );
});
