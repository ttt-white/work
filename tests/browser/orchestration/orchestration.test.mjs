import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewPage } from '../support/preview.mjs';

// Only the WebView boundary is simulated. Scheduling, IPC, and PTYs are exercised by Go tests.
function desktop({ slow, guided }) {
  const project = { path: '/example/chat', name: 'chat', branch: 'main' };
  const workspace = {
    ...project,
    recent: [project, { path: '/example/docs', name: 'docs', branch: 'main' }],
    files: [],
    branches: [],
    changes: [],
    detached: false,
  };
  localStorage.setItem('work-shell-preferences', JSON.stringify({ defaultAgent: 'pi', theme: 'light' }));
  const agents = ['pi', 'claude', 'codex', 'antigravity', 'opencode', 'cursor'];
  const models = agents.map((agent) => ({
    agent,
    label: agent + ' demo',
    value: agent + '/demo',
    default: true,
    efforts: [],
    defaultEffort: '',
    fast: false,
    contextWindow: 32000,
  }));
  const listeners = new Map();
  let run;
  let activity = [];
  const acceptance = {
    dispatchId: 'd0',
    branch: 'main',
    head: '0123456789abc',
    existing: ['user.txt'],
    version: 'abc',
    revision: 0,
    commands: [],
    attempts: [],
    status: 'pending',
    patch: '@@ -1 +1 @@\n-before\n+after',
    files: [{ path: 'user.txt', added: 1, removed: 1, existing: true }],
  };
  window.invalidateAcceptance = () => {
    acceptance.status = 'stale';
    acceptance.version = 'def';
  };
  let revision = 0;
  const notify = () => listeners.get('orchestration-changed')?.forEach((cb) => cb(true));
  window.repeatEvent = notify;
  window.calls = [];
  const summary = () => ({
    id: run.id,
    sourceTab: run.config.sourceTab,
    coordinated: !!run.config.autonomous,
    revision,
    status: run.status,
    goal: run.config.goal,
    createdAt: run.createdAt,
    completedAt: run.completedAt,
    mode: run.config.mode,
    active: +!run.completedAt,
    waiting: run.workers.filter((worker) => worker.status === 'waiting').length,
    finished: run.completedAt ? 2 : 0,
    open: 2,
    workerCount: 2,
  });
  window.mygo = {
    on(name, listener) {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set);
      set.add(listener);
      return () => set.delete(listener);
    },
    channel: (listener) => ({ listener }),
    async callWith(method, args, opts) {
      if (method === 'RemoteService.DiscussOrchestration')
        return window.mygo.callWith('AppService.DiscussOrchestration', args.slice(1), opts);
      if (method === 'RemoteService.WindowHost') return { connected: true, via: 'lan', latency: 2, generation: 1 };
      if (method === 'RemoteService.Call') {
        const [name, params] = args;
        return JSON.stringify(
          await window.mygo.callWith(
            name.startsWith('acceptance.')
              ? 'AcceptanceService.' + name[11].toUpperCase() + name.slice(12)
              : 'AppService.' + name[0].toUpperCase() + name.slice(1),
            JSON.parse(params),
          ),
        );
      }
      const action = method.replace('AppService.', '');
      if (/Orchestration|Worker|^Chat$/.test(action)) window.calls.push([action, ...JSON.parse(JSON.stringify(args))]);
      switch (action) {
        case 'AcceptanceService.Read':
          return structuredClone(acceptance);
        case 'AcceptanceService.CrossReview':
        case 'AcceptanceService.Start': {
          window.calls.push([action, ...args]);
          acceptance.revision++;
          acceptance.status = 'passed';
          acceptance.attempts.push({
            revision: acceptance.revision,
            status: 'passed',
            version: 'abc',
            startedAt: Date.now(),
            checks: args[1].map((command) => ({ command, exitCode: 0, durationMs: 42, stdout: 'ok' })),
          });
          return;
        }
        case 'AcceptanceService.Decide':
          window.calls.push([action, ...args]);
          acceptance.status = args[1];
          acceptance.attempts.at(-1).decision = args[1];
          return;
        case 'Workspace':
        case 'WorkspaceDetails':
        case 'SelectWorkspace':
          return workspace;
        case 'GetAwakeStatus':
          return { mode: 'off', screen: false, active: false, revision: 1 };
        case 'ListWorktrees':
          return {
            repositoryPath: args[0] || project.path,
            rootPath: args[0] || project.path,
            worktrees: [],
            defaultBase: 'refs/heads/main',
            branches: [
              { name: 'main', remote: false },
              { name: 'dev', remote: false },
            ],
          };
        case 'PreviewAutomationSetup':
          return { command: 'echo setup ' + args[1], hash: 'hash-' + args[1] };
        case 'ClaimAutomationTerminal':
          return { runId: '' };
        case 'Catalog':
          return { models, unavailable: [] };
        case 'SlashCommands':
          return {
            agent: args[0],
            commands: [{ name: 'orchestration', description: 'Launch Orca workers' }],
            skills: [
              { name: 'orchestration', description: 'Run work in separate Orca worker agents', scope: 'home' },
              { name: 'review', description: '检查变更', scope: 'repo' },
            ],
          };
        case 'ReadOrchestrationSetup':
          return {
            agents: agents.slice(0, 4),
            preferences: {
              revision: 1,
              nestedWorkerMaxDepth: 4,
              workerAutoReleaseEnabled: true,
              coordinatorApprovalsEnabled: false,
            },
            skillStatus: 'current',
            coverage: [],
          };
        case 'OrchestrationUpdates':
          return {
            initial: args[0] < 0,
            cursor: revision,
            activity,
            more: false,
            removed: [],
            rows: run && args[0] < revision ? [summary()] : [],
          };
        case 'ListOrchestrations':
          return run ? [summary()] : [];
        case 'ReadOrchestration':
          window.orchestrationReads = (window.orchestrationReads ?? 0) + 1;
          if (window.failOrchestrationReads) throw new Error('暂时无法读取编排');
          return structuredClone(run);
        case 'DiscussOrchestration': {
          if (slow) await new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('cancelled'))));
          const { config, message } = args[0];
          const ask = !message && !config.previewId;
          const revised = message.includes('改为并行');
          const goal = config.goal || message || '核对仓库待办';
          const proposal = { goal, previewId: 'preview-' + window.calls.length, projectPath: project.path };
          args[1].listener({
            delta: ask ? '已核对分支 main。你希望完成什么目标？' : revised ? '按你的要求改为并行。' : '先检查接口，再验证结果。',
          });
          if (!ask)
            proposal.plan = {
              mode: 'graph',
              prompts: ['分析接口', guided ? '复核表单' : '验证表单'],
              dependencies: [[], revised ? [] : [0]],
              ...(guided
                ? {
                    assignments: [
                      { agent: 'claude', model: 'claude/demo' },
                      { agent: 'codex', model: 'codex/demo' },
                    ],
                  }
                : {}),
            };
          return { proposal, usage: { tokens: 100, window: 32000 } };
        }
        case 'PlanOrchestration':
          if (slow) await new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('cancelled'))));
          if (guided)
            return {
              mode: 'graph',
              prompts: ['分析接口', '复核表单'],
              dependencies: [[], [0]],
              assignments: [
                { agent: 'claude', model: 'claude/demo' },
                { agent: 'codex', model: 'codex/demo' },
              ],
            };
          return { mode: 'graph', prompts: ['分析接口', '验证表单'], dependencies: [[], [0]] };
        case 'StartOrchestration': {
          const config = args[0];
          const workers = config.tasks.map((t, i) => ({
            id: 'w' + i,
            taskId: 't' + i,
            status: i ? 'queued' : 'waiting',
            dispatchId: i ? '' : 'd0',
            workspacePath: project.path,
            branch: 'main',
            output: '',
            error: '',
            warning: '',
            completedAt: 0,
            closedAt: 0,
            releaseAt: 0,
            exchanges: i ? [] : [{ id: 'q', kind: 'ask', question: '使用哪个字段？', createdAt: Date.now(), answeredAt: 0 }],
          }));
          run = {
            id: 'local',
            config,
            workers,
            tasks: workers.map((w) => ({ id: w.taskId, status: w.status })),
            summary: '',
            createdAt: Date.now(),
            completedAt: 0,
            depth: 1,
            status: 'running',
            revision: ++revision,
          };
          if (guided) {
            run.messages = [];
            Object.assign(workers[0], { status: 'running', startedAt: Date.now() - 12100, exchanges: [] });
            window.publishCLIReceipts = () => {
              run.commandLog = [
                { role: 'coordinator', name: 'worker-start', at: Date.now(), taskId: 't0', dispatchId: 'old-attempt' },
                { role: 'coordinator', name: 'worker-start', at: Date.now(), taskId: 't1', dispatchId: 'd1', blocked: true },
              ];
              run.revision = ++revision;
              notify();
            };
            window.publishCurrentDispatch = () => {
              run.commandLog.push(
                { role: 'coordinator', name: 'worker-start', at: Date.now(), taskId: 't0', dispatchId: 'd0' },
                { role: 'worker', name: 'task-update --note', at: Date.now(), taskId: 't0', dispatchId: 'd0' },
              );
              run.revision = ++revision;
              notify();
            };
            window.emitActivity = (detail) => {
              activity = [{ dispatchId: 'd0', label: '读取文件', detail, state: 'running', startedAt: Date.now() }];
              notify();
            };
            window.emitActivity('src/login.ts');
            window.requestTool = () => {
              workers[0].status = 'waiting';
              workers[0].exchanges = [
                { id: 'q', kind: 'tool', question: '运行命令\necho fixture', createdAt: Date.now(), answeredAt: 0 },
              ];
              run.revision = ++revision;
              notify();
            };
            window.completeWorkers = () => {
              for (const w of workers) Object.assign(w, { status: 'completed', completedAt: Date.now() });
              Object.assign(run, { completedAt: Date.now(), status: 'completed', summary: '首次验收通过', revision: ++revision });
              notify();
            };
          }
          notify();
          return structuredClone(run);
        }
        case 'HoldOrchestrationTask': {
          run.tasks[0].held = args[2];
          run.workers[0].status = args[2] ? 'paused' : 'running';
          run.revision = ++revision;
          notify();
          return;
        }
        case 'GuideOrchestration': {
          const [id, tab, request, body, again] = args;
          if (tab !== run.config.sourceTab || again !== !!run.completedAt) throw Error('来源或状态错误');
          const msg = { id: request, from: 'user', to: 'run:' + id, type: 'directive', body, createdAt: Date.now() };
          run.messages.push(msg, {
            id: 'reply-' + request,
            from: 'run:' + id,
            to: 'tab:' + tab,
            type: 'coordinator_note',
            body: again ? '已安排再次复核' : '已通知工作者检查边界',
            createdAt: Date.now(),
          });
          Object.assign(run, { completedAt: 0, status: 'running', summary: '', revision: ++revision });
          notify();
          return msg;
        }
        case 'AnswerWorker': {
          Object.assign(run.workers[0].exchanges[0], { answer: args[4], by: 'user', answeredAt: Date.now() });
          run.workers[0].status = 'completed';
          run.workers[0].completedAt = Date.now();
          run.gates = [
            {
              id: 'scope',
              kind: 'scope',
              taskId: 't1',
              question: '需要新工作树',
              options: ['allow', 'deny'],
              setupCommand: 'pnpm install --offline',
              proposal: {
                ...run.config.tasks[1],
                projectPath: '/example/docs',
                baseBranch: 'main',
                newWorktree: true,
                setupHash: 'abc123',
              },
            },
          ];
          run.revision = ++revision;
          notify();
          return;
        }
        case 'ResolveOrchestrationGate': {
          Object.assign(run.gates[0], { resolution: args[2], resolvedAt: Date.now() });
          run.workers[1].status = 'completed';
          run.workers[1].completedAt = Date.now();
          run.status = 'completed';
          run.completedAt = Date.now();
          run.summary = '字段与接口验证已通过';
          run.revision = ++revision;
          notify();
          return;
        }
        default:
          return [];
      }
    },
  };
}
async function chat(t, { slow = false, remote = false, guided = false } = {}) {
  const { page, url } = await previewPage(t);
  await page.addInitScript(desktop, { slow, remote, guided });
  await page.goto(url + (remote ? '?remote=other&hostName=Other&hostOS=linux' : ''));
  const editor = page.locator('[data-native-chat-prompt-editor]:visible');
  await editor.waitFor();
  return { page, editor };
}
test('/orchestration 与个人技能重名时仅显示一条中文命令', async (t) => {
  const { page, editor } = await chat(t);
  const picker = page.getByRole('listbox', { name: '输入建议' });
  await editor.fill('/');
  // Wait for the on-disk catalog, including the conflicting skill, to arrive.
  await picker.getByText('检查变更', { exact: true }).waitFor();
  for (const query of ['/', '/orchestration', '/编排']) {
    if (query !== '/') await editor.fill(query);
    const matches = picker.getByRole('option').filter({ hasText: 'orchestration' });
    await matches.getByText('编排多个智能体分工协作，确认计划后执行并汇总结果', { exact: true }).waitFor();
    assert.equal(await matches.count(), 1);
    assert.ok((await matches.innerText()).includes('[目标]'));
    assert.doesNotMatch(await picker.innerText(), /orca/i);
  }
  await editor.press('Tab');
  assert.equal((await editor.innerText()).trim(), '/orchestration');
  assert.equal(await page.locator('[data-orchestration-dialog]').count(), 0);
});
async function open(t, options) {
  const { page, editor } = await chat(t, options);
  await editor.fill('/orchestration 核对接口');
  await editor.press('Enter');
  const dialog = page.locator('[data-orchestration-dialog]');
  if (!options?.slow) {
    const preview = page.locator('[data-work-orchestration-plan]');
    await preview.getByText('分析接口', { exact: true }).waitFor();
    assert.equal(await dialog.count(), 0);
    await preview.getByRole('button', { name: '编辑计划' }).click();
  }
  return { page, editor, dialog };
}
test('编排轮询暂时失败时保留详情、草稿和焦点并自动恢复', async (t) => {
  const { page, dialog } = await open(t);
  await dialog.getByRole('button', { name: '确认并开始编排' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('[data-native-chat-worker-dock]').getByLabel('打开编排详情').click();
  const run = dialog.locator('[data-worker-run]');
  await run.waitFor();
  const answer = run.getByLabel('答复工作者');
  await answer.fill('轮询期间保留的答复草稿');
  const identity = await run.elementHandle();
  const reads = await page.evaluate(() => {
    window.failOrchestrationReads = true;
    return window.orchestrationReads;
  });
  await dialog.getByRole('alert').filter({ hasText: '暂时无法读取编排' }).waitFor();
  assert.equal(await identity.evaluate((el) => el.isConnected), true);
  assert.equal(await answer.inputValue(), '轮询期间保留的答复草稿');
  assert.equal(await answer.evaluate((el) => el === document.activeElement), true);
  await page.evaluate(() => (window.failOrchestrationReads = false));
  await page.waitForFunction((reads) => window.orchestrationReads >= reads + 2, reads);
  await dialog.getByRole('alert').filter({ hasText: '暂时无法读取编排' }).waitFor({ state: 'hidden' });
  assert.equal(await identity.evaluate((el) => el.isConnected), true);
  assert.equal(await answer.inputValue(), '轮询期间保留的答复草稿');
});
test('斜杠编排先生成可编辑的依赖图，只展示首期智能体，确认后才执行', async (t) => {
  const { page, editor, dialog } = await open(t);
  await dialog.getByText(/已生成可编辑计划/).waitFor();
  const task = dialog.locator('[data-worker-task="0"]');
  assert.equal(await dialog.getByLabel('编排目标').inputValue(), '核对接口');
  assert.equal(await dialog.locator('[data-worker-task]').count(), 2);
  assert.equal(await dialog.getByLabel('自主协调').getAttribute('aria-checked'), 'true');
  await task.locator('[data-agent-launch-picker-trigger]').click();
  const tabs = page.locator('[data-agent-launch-picker] [role=tab]');
  await tabs.first().waitFor();
  const names = await tabs.evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label') || row.innerText.trim()));
  assert.deepEqual(names.sort(), ['Antigravity', 'Claude', 'Codex', 'Pi']);
  await page.keyboard.press('Escape');
  const start = dialog.getByRole('button', { name: '确认并开始编排' });
  await dialog.getByLabel('工作者 1 依赖工作者 2').click();
  await dialog.getByText(/依赖形成循环/).waitFor();
  assert.equal(await start.isDisabled(), true);
  await dialog.getByLabel('工作者 1 依赖工作者 2').click();
  await task.getByLabel('工作者 1 的任务').fill('分析接口的字段');
  const calls = () =>
    page.evaluate(() =>
      window.calls.filter(([name]) =>
        [
          'DiscussOrchestration',
          'PlanOrchestration',
          'StartOrchestration',
          'AnswerWorker',
          'ResolveOrchestrationGate',
          'Chat',
        ].includes(name),
      ),
    );
  assert.deepEqual(
    (await calls()).map(([name]) => name),
    ['DiscussOrchestration'],
  );
  await start.click();
  await dialog.waitFor({ state: 'hidden' });
  const config = (await calls())[1][1];
  assert.equal(config.concurrency, 4);
  assert.ok(config.sourceTab);
  assert.equal(config.autonomous, true);
  assert.equal(config.tasks[0].prompt, '分析接口的字段');
  assert.deepEqual(config.tasks[1].dependsOn, [0]);
  const dock = page.locator('[data-native-chat-worker-dock]');
  await dock.getByText('使用哪个字段？').waitFor();
  await editor.fill('下一条消息的草稿');
  await dock.getByLabel('答复工作者').fill('昵称');
  await dock.getByRole('button', { name: '发送答复' }).click();
  await dock.getByText('pnpm install --offline').waitFor();
  await dock.getByRole('button', { name: '确认新增范围' }).click();
  await page.getByText('字段与接口验证已通过', { exact: true }).first().waitFor();
  await page.evaluate(() => {
    window.repeatEvent();
    window.repeatEvent();
  });
  await page.waitForFunction(() => window.calls.some(([name, seq]) => name === 'OrchestrationUpdates' && seq === 3));
  assert.equal(await page.getByText('字段与接口验证已通过', { exact: true }).count(), 1);
  assert.match(await editor.innerText(), /下一条消息的草稿/);
  assert.deepEqual(
    (await calls()).map(([name]) => name),
    ['DiscussOrchestration', 'StartOrchestration', 'AnswerWorker', 'ResolveOrchestrationGate'],
  );
  await dock.getByLabel('打开编排详情').click();
  await dialog.getByText('协调者汇总').waitFor();
  await dialog.getByLabel('关闭编排').click();
});
test('取消自动规划不会派发，聊天里的原始命令仍在', async (t) => {
  const { page, editor, dialog } = await open(t, { slow: true });
  await page.waitForFunction(() => window.calls.some(([name]) => name === 'DiscussOrchestration'));
  await editor.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('[data-tab-group-body-id]:visible').getByText('/orchestration 核对接口', { exact: true }).first().waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls
        .filter(([name]) => /DiscussOrchestration|PlanOrchestration|StartOrchestration|^Chat$/.test(name))
        .map(([name]) => name),
    ),
    ['DiscussOrchestration'],
  );
});
test('远程窗口可以规划并启动编排，无需额外功能授权', async (t) => {
  const { page, dialog } = await open(t, { remote: true });
  await dialog.getByText(/已生成可编辑计划/).waitFor();
  await dialog.getByRole('button', { name: '确认并开始编排', exact: true }).click();
  await page.waitForFunction(() => window.calls.some(([name]) => name === 'StartOrchestration'));
  assert.equal(await page.getByText(/编排仅支持本机/).count(), 0);
  const calls = await page.evaluate(() => window.calls.map(([name]) => name));
  assert(calls.includes('DiscussOrchestration'));
  assert(calls.includes('StartOrchestration'));
});

test('依赖图可以单独指定子工作树，换分支后必须重新授权脚本', async (t) => {
  const { page, dialog } = await open(t);
  await dialog.getByText(/已生成可编辑计划/).waitFor();
  const task = dialog.locator('[data-worker-task="1"]');
  await task.getByLabel('工作者 2 工作区').click();
  await page.getByText('新建子工作树', { exact: true }).click();
  await task.getByLabel('工作者 2 工作树名称').fill('review');
  await task.getByText('检查初始化脚本').click();
  await task.getByText('echo setup refs/heads/main').waitFor();
  const consent = task.getByRole('checkbox', { name: '允许在此工作树执行脚本' });
  await consent.click();
  await task.getByLabel('工作者 2 基础分支').click();
  await page.getByText('dev', { exact: true }).click();
  await task.getByText('echo setup refs/heads/dev').waitFor();
  assert.equal(await consent.getAttribute('aria-checked'), 'false');
  await consent.click();
  await dialog.getByRole('button', { name: '确认并开始编排' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const config = await page.evaluate(() => window.calls.find(([method]) => method === 'StartOrchestration')[1]);
  assert.ok(!config.tasks[0].newWorktree);
  assert.ok(!config.tasks[0].setupHash);
  assert.equal(config.tasks[1].worktreeName, 'review');
  assert.equal(config.tasks[1].childWorktree, true);
  assert.equal(config.tasks[1].baseBranch, 'refs/heads/dev');
  assert.equal(config.tasks[1].setupHash, 'hash-refs/heads/dev');
  assert.deepEqual(config.tasks[1].dependsOn, [0]);
});

async function guidedRun(t, remote = false) {
  const context = await open(t, { guided: true, remote });
  const { page, dialog } = context;
  await dialog.getByText(/已生成可编辑计划/).waitFor();
  await dialog.getByLabel('工作者 1 权限').click();
  await page.getByText('原生审批（由我确认）', { exact: true }).click();
  await dialog.getByText(/协调者不能代为批准/).waitFor();
  await dialog.getByRole('button', { name: '确认并开始编排' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const config = await page.evaluate(() => window.calls.find(([name]) => name === 'StartOrchestration')[1]);
  assert.deepEqual(
    config.tasks.map((t) => [t.agent, t.model, !!t.nativeApproval]),
    [
      ['claude', 'claude/demo', true],
      ['codex', 'codex/demo', false],
    ],
  );
  const dock = page.locator('[data-native-chat-worker-dock]');
  await dock.getByRole('button', { name: '发给协调者' }).waitFor();
  return { ...context, dock, config };
}

for (const remote of [false, true])
  test((remote ? '远程' : '本机') + '验收确认后才验证，人工决定独立于命令状态，工作区变化后失效', async (t) => {
    const { page, dock, dialog } = await guidedRun(t, remote);
    await page.evaluate(() => window.completeWorkers());
    await dock.getByLabel('打开编排详情').click();
    await dialog.getByRole('tab', { name: '验收' }).click();
    const panel = dialog.locator('[data-acceptance]');
    await panel.getByText('待人工验收', { exact: true }).waitFor();
    await panel.getByText(/查看变更/).click();
    await panel.getByText(/\+after/).waitFor();
    await panel.getByRole('button', { name: '类型检查' }).click();
    await panel.getByRole('button', { name: '开始验证' }).click();
    assert.equal(await page.evaluate(() => window.calls.filter(([name]) => name === 'AcceptanceService.Start').length), 0);
    await page.getByRole('alertdialog').getByRole('button', { name: '确认执行' }).click();
    await panel.getByText('已通过检查，待人工验收', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls.find(([name]) => name === 'AcceptanceService.Start')[2]), [
      'pnpm typecheck',
    ]);
    await panel.getByRole('button', { name: '接受结果' }).click();
    await panel.getByText('已接受', { exact: true }).waitFor();
    await page.setViewportSize({ width: 535, height: 540 });
    await page.evaluate(() => {
      document.documentElement.classList.add('dark');
      window.invalidateAcceptance();
    });
    await panel.getByLabel('刷新验收').click();
    await panel.getByText('结果已过期', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '接受结果' }).isDisabled(), true);
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.WORK_ROADMAP_SHOTS)
      await page.screenshot({
        path: process.env.WORK_ROADMAP_SHOTS + '/acceptance-' + (process.env.WORK_PREVIEW_BROWSER || 'webkit') + '.png',
      });
  });

test('原聊天可直接干预和继续同一编排，协调消息只投递一次', async (t) => {
  const { page, editor, dock, config } = await guidedRun(t);
  await editor.fill('也要检查边界');
  await editor.press('Enter');
  await page.getByText('已通知工作者检查边界', { exact: true }).first().waitFor();
  assert.equal((await editor.innerText()).trim(), '');
  await page.evaluate(() => window.completeWorkers());
  await page.getByText('首次验收通过', { exact: true }).first().waitFor();
  await dock.getByRole('button', { name: '继续协调' }).click();
  await editor.fill('再复核一遍');
  await editor.press('Enter');
  await page.getByText('已安排再次复核', { exact: true }).first().waitFor();
  await page.evaluate(() => window.repeatEvent());
  await dock.getByRole('button', { name: '发给协调者' }).click();
  await dock.getByRole('button', { name: '联系协调者' }).waitFor();
  for (const text of ['也要检查边界', '已通知工作者检查边界', '首次验收通过', '再复核一遍', '已安排再次复核']) {
    assert.equal(await page.getByText(text, { exact: true }).count(), 1, text);
  }
  const calls = await page.evaluate(() => window.calls.filter(([name]) => name === 'GuideOrchestration' || name === 'Chat'));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([name, id, tab]) => name === 'GuideOrchestration' && id === 'local' && tab === config.sourceTab));
  assert.notEqual(calls[0][3], calls[1][3]);
  assert.deepEqual(
    calls.map((c) => c.slice(4)),
    [
      ['也要检查边界', false],
      ['再复核一遍', true],
    ],
  );
});

test('悬浮面板展示工具活动和依赖，支持键盘操作及暂停恢复', async (t) => {
  const { page, dock } = await guidedRun(t);
  const pill = dock.locator('[data-worker-dock-pill]');
  const panel = page.locator('[data-worker-dock-panel]');
  await pill.hover();
  await panel.getByText('读取文件 src/login.ts', { exact: true }).waitFor();
  await page.evaluate(() => window.emitActivity('src/form.ts'));
  await panel.getByText('读取文件 src/form.ts', { exact: true }).waitFor();
  await pill.click();
  await panel.getByRole('button', { name: '暂停工作者 1' }).click();
  await panel.getByText('已暂停', { exact: true }).waitFor();
  await panel.getByRole('button', { name: '恢复工作者 1' }).click();
  await panel.getByRole('button', { name: '暂停工作者 1' }).waitFor();
  await panel.getByText('复核表单', { exact: true }).click();
  await panel.getByText('依赖 #1', { exact: true }).waitFor();
  const box = await panel.boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 1280);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await pill.press('ArrowUp');
  await panel.waitFor();
  await page.waitForFunction(() => document.activeElement.closest('[data-worker-dock-panel]'));
  await page.keyboard.press('Escape');
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter(([name]) => name === 'HoldOrchestrationTask').map((c) => c.slice(1))),
    [
      ['local', 't0', true],
      ['local', 't0', false],
    ],
  );
});

test('原生审批只发送一次，保留聊天草稿', async (t) => {
  const { page, dock, editor } = await guidedRun(t);
  await editor.fill('一条未发送的协调指令');
  await page.evaluate(() => window.requestTool());
  await dock.getByText(/echo fixture/).waitFor();
  await dock.getByRole('button', { name: '批准本次请求' }).click();
  await dock.getByText('pnpm install --offline').waitFor();
  assert.match(await editor.innerText(), /未发送的协调指令/);
  assert.deepEqual(await page.evaluate(() => window.calls.filter(([name]) => name === 'AnswerWorker')), [
    ['AnswerWorker', 'local', 'w0', 'q', 'allow', ''],
  ]);
});

test('空目标技能在原聊天追问，允许文字调整，确认后显示真实派发和依赖', async (t) => {
  const { page, editor } = await chat(t, { guided: true });
  const preview = page.locator('[data-work-orchestration-plan]');
  const callList = () =>
    page.evaluate(() =>
      window.calls.filter(([name]) => ['DiscussOrchestration', 'StartOrchestration', 'PlanOrchestration', 'Chat'].includes(name)),
    );
  const send = async (text) => {
    await editor.fill(text);
    await editor.press('Enter');
  };
  await editor.fill('/skill:orchestration');
  const picker = page.getByRole('listbox', { name: '输入建议' });
  await picker.getByText('编排多个智能体分工协作，确认计划后执行并汇总结果', { exact: true }).waitFor();
  assert.doesNotMatch(await picker.innerText(), /orca/i);
  await editor.press('Enter');
  await page
    .getByText(/已核对分支 main/)
    .first()
    .waitFor();
  assert.equal(await preview.getByRole('button', { name: '确认并开始编排' }).count(), 0);
  assert.equal(await page.locator('[data-orchestration-dialog]').count(), 0);
  await send('让 Claude 核对接口，Codex 验证表单');
  await preview.getByText('复核表单', { exact: true }).waitFor();
  assert.equal(await preview.getByText('#1', { exact: true }).count(), 2);
  await send('改为并行，只读');
  await page.getByText('按你的要求改为并行。', { exact: true }).first().waitFor();
  assert.equal(await preview.getByText('—', { exact: true }).count(), 2);
  const before = await callList();
  assert.deepEqual(
    before.map(([name]) => name),
    Array(3).fill('DiscussOrchestration'),
  );
  assert.deepEqual(
    before.map(([, q]) => q.message),
    ['', '让 Claude 核对接口，Codex 验证表单', '改为并行，只读'],
  );
  assert.ok(before[2][1].config.previewId);
  assert.equal(before[2][1].config.tasks.length, 2);
  assert.equal(new Set(before.map(([, q]) => q.config.sourceTab)).size, 1);
  await send('确认执行');
  const workflow = page.locator('[data-work-orchestration-workflow]');
  await workflow.getByText('已启动', { exact: true }).waitFor();
  await page.evaluate(() => window.publishCLIReceipts());
  await workflow.getByRole('button', { name: '查看详情' }).click();
  const detail = page.locator('[data-orchestration-dialog]');
  const log = detail.locator('[data-command-log]');
  await log.getByRole('button', { name: /命令行操作/ }).click();
  await log.getByText('提交时待确认').waitFor();
  assert.equal(await workflow.getByText('已通过命令行启动', { exact: true }).count(), 0);
  await page.evaluate(() => window.publishCurrentDispatch());
  await log.getByText('task-update --note', { exact: true }).waitFor();
  assert.equal(await log.locator('li').count(), 4);
  await detail.getByLabel('关闭编排').click();
  await workflow.getByText('已通过命令行启动', { exact: true }).waitFor();
  assert.equal(await preview.count(), 0);
  const calls = await callList();
  assert.deepEqual(
    calls.map(([name]) => name),
    ['DiscussOrchestration', 'DiscussOrchestration', 'DiscussOrchestration', 'StartOrchestration'],
  );
  assert.deepEqual(
    calls[3][1].tasks.map((t) => [t.agent, t.dependsOn, t.allowEdits]),
    [
      ['claude', [], false],
      ['codex', [], false],
    ],
  );
  assert.ok(calls[3][1].sourceMessage);
  assert.equal(
    await page.locator('[data-native-chat-message-author="user"]').getByText('/skill:orchestration', { exact: true }).count(),
    1,
  );
  assert.equal(await page.getByText('/orchestration 让 Claude 核对接口，Codex 验证表单', { exact: true }).count(), 0);
  await page.evaluate(() => window.completeWorkers());
  await workflow.getByText('已完成', { exact: true }).first().waitFor();
  assert.equal(await workflow.getByText('已完成', { exact: true }).count(), 2);
});

test('重复技能可以根据仓库提出建议，取消后回到普通聊天，不视为确认', async (t) => {
  const { page, editor } = await chat(t);
  // A delayed first line can move an enabled button between pointerdown and pointerup.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const table = document.querySelector('[data-work-orchestration-plan] table');
      if (!table) return;
      const row = table.closest('[data-native-chat-message-author]');
      window.planIntroAtOpen = row.querySelector('[data-native-chat-quote-source]')?.textContent;
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  for (const command of ['/skill:orchestration', '/orchestration']) {
    await editor.fill(command);
    await editor.press('Enter');
    if (command.startsWith('/skill'))
      await page
        .getByText(/已核对分支 main/)
        .first()
        .waitFor();
  }
  const plan = page.locator('[data-work-orchestration-plan]');
  await plan.getByText('核对仓库待办', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.planIntroAtOpen), '先检查接口，再验证结果。');
  await editor.fill('保留下一条草稿');
  await plan.getByRole('button', { name: '退出编排' }).click();
  await plan.waitFor({ state: 'hidden' });
  assert.match(await editor.innerText(), /保留下一条草稿/);
  assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'StartOrchestration' || name === 'Chat')), false);
});

test('编排菜单解释方式和适用范围，示例只填入可编辑计划', async (t) => {
  const { page } = await chat(t);
  await page.locator('[data-orchestration-trigger]').click();
  const dialog = page.locator('[data-orchestration-dialog]');
  await dialog.getByText('如何选择编排方式').waitFor();
  const text = await dialog.innerText();
  for (const name of [
    '移交活动任务',
    '移交给另一个工作树',
    '并行运行独立工作',
    '分阶段工作',
    '创建独立工作树',
    '自定义任务依赖',
    '自主协调',
    '原聊天',
    '运行记录',
    '命令行操作',
    '协调者可直接用命令行',
    '仅支持本机',
    'Antigravity',
  ])
    assert.ok(text.includes(name), name);
  assert.doesNotMatch(text, /orca/i);
  await dialog.getByRole('button', { name: /自定义任务依赖/ }).click();
  await page.getByRole('button', { name: '使用示例' }).click();
  await dialog.getByLabel('编排目标').waitFor();
  assert.match(await dialog.getByLabel('编排目标').inputValue(), /缓存方案/);
  assert.equal(await dialog.locator('[data-worker-task]').count(), 3);
  for (const i of [1, 2]) assert.equal(await dialog.getByLabel('工作者 3 依赖工作者 ' + i).getAttribute('aria-checked'), 'true');
  assert.equal(
    await page.evaluate(
      () =>
        window.calls.filter(([name]) => ['PlanOrchestration', 'StartOrchestration', 'DiscussOrchestration'].includes(name))
          .length,
    ),
    0,
  );
});

test('交叉审查默认只读并二次确认', async (t) => {
  const { page, dock, dialog } = await guidedRun(t);
  await page.evaluate(() => window.completeWorkers());
  await dock.getByLabel('打开编排详情').click();
  await dialog.getByRole('tab', { name: '验收' }).click();
  const panel = dialog.locator('[data-acceptance]');
  await panel.getByText('交叉审查', { exact: true }).click();
  await panel.getByRole('button', { name: '类型检查' }).click();
  await panel.getByText('确认审查计划').click();
  await page.getByText(/仅审查，不授权/).waitFor();
  await page.getByRole('alertdialog').getByRole('button', { name: '确认执行' }).click();
  await panel.getByText('已通过检查，待人工验收', { exact: true }).waitFor();
  const plan = await page.evaluate(() => window.calls.find(([name]) => name === 'AcceptanceService.CrossReview')[3]);
  assert.equal(plan.repairs, 0);
  assert.equal(plan.edit, false);
  assert.ok(['pi', 'claude'].includes(plan.reviewer.agent));
});

test('工作流模板预览、输入参数、版本和导入校验', async (t) => {
  const { page } = await chat(t);
  await page.locator('[data-orchestration-trigger]').click();
  const dialog = page.locator('[data-orchestration-dialog]');
  await dialog.getByRole('button', { name: '新建编排', exact: true }).first().click();
  const click = (name) => dialog.getByRole('button', { name, exact: true }).click();
  await click('工作流模板');
  await click('新功能开发');
  await dialog.getByLabel('参数 需求').fill('表单');
  await click('应用到编辑器');
  assert.equal(await dialog.locator('[data-worker-task]').count(), 5);
  assert.match(await dialog.getByLabel('编排目标').inputValue(), /表单/);
  await click('保存当前计划为模板');
  await click('保存当前计划为模板');
  await dialog.getByText('新功能开发 · v2', { exact: true }).click();
  await click('应用到编辑器');
  assert.equal((await dialog.getByLabel('编排目标').inputValue()).split('验收条件：').length, 2);
  await click('创建自动化');
  await page.getByText('创建暂停的工作流自动化？').waitFor();
  await page.getByRole('button', { name: '取消', exact: true }).last().click();
  await dialog.getByLabel('模板 JSON').fill('{"version":3}');
  await click('预览导入');
  await dialog.getByText(/请检查模板版本/).waitFor();
  assert.equal(await page.evaluate(() => window.calls.some(([name]) => name === 'StartOrchestration')), false);
});
