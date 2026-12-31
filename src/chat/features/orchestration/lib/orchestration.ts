import type { AgentId, AgentSelection, ChatMessage } from '../../../types';
import { selectModel } from '../../../data.ts';
import type { CodexResume, Model, OrchestrationPlan, OrchestrationRequest, OrchestrationRun, WorkerTask } from '../../../../mygo.ts';
export const workerAgents: readonly AgentId[] = ['pi', 'claude', 'codex', 'antigravity'];
export const workerModes = {
  handoff: '移交活动任务',
  'worktree-handoff': '移交给另一个工作树',
  sequence: '分阶段工作',
  parallel: '并行运行独立工作',
  worktrees: '为每个工作者创建独立工作树',
  graph: '自定义任务依赖',
};
export type WorkerMode = keyof typeof workerModes;
export const workerModeHelp: Record<WorkerMode, string> = {
  handoff: '把目标、进度和待办交给一个智能体继续处理，省去重复介绍背景。',
  'worktree-handoff': '在已有的另一个 Git 工作树继续任务，当前目录无需切换分支。',
  sequence: '上一步成功后再启动下一步，并传递结果。适合先排查、再修复、最后验证。',
  parallel: '同时调查互不依赖的问题，减少等待。适合多角度审查代码或比较方案。',
  worktrees: '从同一基础分支创建独立的 Git 工作树，让多个智能体同时修改代码，完成后分别审查。',
  graph: '为每项任务指定前置任务。可以先并行调查，再等结果齐全后一起验证。',
};
export const workerStatuses: Record<string, string> = {
  active: '已建立',
  pending: '待安排',
  ready: '就绪',
  blocked: '等待前置条件',
  dispatched: '已派发',
  paused: '已暂停',
  pausing: '正在暂停',
  interacting: '终端等待操作',
  unconfirmed: '结果待核实',
  queued: '等待中',
  starting: '正在启动',
  running: '运行中',
  summarizing: '正在汇总',
  completed: '已完成',
  succeeded: '成功',
  waiting: '等待答复',
  failed: '失败',
  cancelled: '已取消',
  skipped: '已跳过',
};
export type WorkerPlanning = {
  draft: OrchestrationRequest;
  branch: string;
  ready: boolean;
  starting: boolean;
};
export type WorkerSeed = {
  /** Keep an imported draft local until the user requests a plan. */
  autoPlan?: boolean;
  initial?: OrchestrationRequest;
  sourceThread?: CodexResume;
  runId?: string;
  taskId?: string;
  acceptance?: boolean;
  goal: string;
  path: string;
  agent: AgentId;
  selection: AgentSelection;
  context: string;
  create: boolean;
  sourceTab: string;
  originalDraft: string;
};
export function workerContext(messages: ChatMessage[]) {
  const history = messages
    .filter((m) => m.kind !== 'harness-switch' && !m.streaming && !m.failed && !m.stopped && m.markdown.trim())
    .slice(-12);
  return history
    .map((m) => (m.role === 'user' ? '用户' : '助手') + '：' + m.markdown)
    .join('\n\n')
    .slice(-28000)
    .replace(/^[\udc00-\udfff]/, '');
}
export const solo = (mode: string) => mode === 'handoff' || mode === 'worktree-handoff';
export const sharedParallel = (c: OrchestrationRequest) => ['parallel', 'graph'].includes(c.mode) && c.tasks.length > 1;
export function defaultTask(agent: string, selection?: AgentSelection): WorkerTask {
  return {
    agent,
    surface: 'chat',
    model: selection?.model ?? '',
    effort: selection?.effort === 'default' ? '' : (selection?.effort ?? ''),
    fast: !!selection?.fastMode,
    allowEdits: false,
    reviewEdits: false,
    nativeApproval: false,
    prompt: '',
    dependsOn: [],
  };
}
export function newOrchestration(seed: WorkerSeed, projectPath: string): OrchestrationRequest {
  const task = workerAgents.includes(seed.agent) ? defaultTask(seed.agent, seed.selection) : defaultTask('pi');
  return {
    sourceTab: seed.sourceTab,
    ...(seed.agent === 'codex' && seed.sourceThread ? { sourceThread: seed.sourceThread } : {}),
    autonomous: true,
    concurrency: 4,
    requestId: crypto.randomUUID(),
    projectPath,
    workspacePath: seed.path,
    baseBranch: '',
    goal: seed.goal,
    context: seed.context,
    mode: 'handoff',
    coordinator: task,
    tasks: [{ ...task }],
    parentRunId: '',
    parentWorkerId: '',
    summarize: false,
    followUp: false,
  };
}
export function replanOrchestration(run: OrchestrationRun, sourceTab: string): OrchestrationRequest {
  const config = { ...run.config };
  delete config.sourceThread;
  delete config.sourceMessage;
  delete config.previewId;
  // A coordinator can add work to a single handoff, or change the dependency
  // graph of an initially sequential plan. Preserve those actual edges.
  const graph =
    config.tasks.length > 1 &&
    config.mode !== 'worktrees' &&
    (solo(config.mode) ||
      config.tasks.some((task, i) => {
        const expected = config.mode === 'sequence' && i > 0 ? [i - 1] : [];
        return task.dependsOn?.length !== expected.length || task.dependsOn?.some((n, j) => n !== expected[j]);
      }));
  return {
    ...config,
    mode: graph ? 'graph' : config.mode,
    sourceTab,
    requestId: crypto.randomUUID(),
    setupHash: '',
    parentRunId: '',
    parentWorkerId: '',
    followUp: false,
    tasks: config.tasks.map((t) => ({
      ...t,
      allowEdits: false,
      reviewEdits: false,
      nativeApproval: false,
      setupHash: '',
      parentId: '',
      dependsOn: [...(t.dependsOn ?? [])],
    })),
  };
}
export function nextWorkerRun(run: OrchestrationRun, index: number, followUp: boolean): OrchestrationRequest {
  const w = run.workers[index]!,
    old = run.config.tasks[index]!;
  const task = {
    ...defaultTask(old.agent),
    model: old.model,
    effort: old.effort,
    fast: old.fast,
    surface: old.surface ?? 'chat',
  };
  const config = { ...run.config };
  delete config.sourceThread;
  delete config.sourceMessage;
  delete config.previewId;
  return {
    ...config,
    projectPath: old.projectPath || run.config.projectPath,
    setupHash: '',
    requestId: crypto.randomUUID(),
    mode: 'handoff',
    goal: '',
    context: '',
    baseBranch: '',
    parentRunId: run.id,
    parentWorkerId: w.id,
    workspacePath: w.workspacePath,
    tasks: [task],
    coordinator: task,
    followUp,
    summarize: false,
  };
}
export function withoutTask(tasks: WorkerTask[], index: number) {
  return tasks
    .filter((_, i) => i !== index)
    .map((t) => ({ ...t, dependsOn: t.dependsOn.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i)) }));
}
// Retain the inactive workers and graph edges while trying another mode. A
// permission, unlike text, should never be restored behind the user's back.
export function updateWorkerDraft(current: OrchestrationRequest, patch: Partial<OrchestrationRequest>): OrchestrationRequest {
  const draft = { ...current, ...patch };
  if (current.workspacePath !== draft.workspacePath || current.projectPath !== draft.projectPath) delete draft.previewId;
  // Editing the handoff or changing the destination must not reintroduce
  // omitted context through an existing native thread.
  if (
    !draft.autonomous ||
    draft.coordinator.agent !== 'codex' ||
    current.workspacePath !== draft.workspacePath ||
    current.projectPath !== draft.projectPath ||
    current.context !== draft.context
  ) {
    delete draft.sourceThread;
  }
  if (patch.mode && !solo(patch.mode) && solo(current.mode) && draft.tasks.length === 1 && !patch.tasks) {
    draft.tasks = [
      ...draft.tasks,
      { ...draft.coordinator, prompt: '', allowEdits: false, reviewEdits: false, nativeApproval: false, dependsOn: [] },
    ];
    draft.summarize = true;
  }
  const resetsPlacement =
    current.mode !== draft.mode && (solo(draft.mode) || draft.mode === 'worktrees' || current.mode === 'worktrees');
  if (
    resetsPlacement ||
    current.projectPath !== draft.projectPath ||
    current.workspacePath !== draft.workspacePath ||
    current.baseBranch !== draft.baseBranch ||
    (patch.mode && patch.tasks)
  ) {
    draft.setupHash = '';
    draft.tasks = draft.tasks.map((t) => ({
      ...t,
      projectPath: '',
      workspacePath: '',
      setupHash: '',
      baseBranch: '',
      worktreeName: '',
      newWorktree: false,
      childWorktree: false,
      allowEdits: false,
      reviewEdits: false,
      nativeApproval: false,
    }));
  }
  if (sharedParallel(draft) || current.projectPath !== draft.projectPath || current.workspacePath !== draft.workspacePath) {
    draft.tasks = draft.tasks.map((task, i) =>
      workerSharesPath(draft, i) ? { ...task, allowEdits: false, reviewEdits: false, nativeApproval: false } : task,
    );
  }
  return draft;
}
export function safeWorkerOptions(c: OrchestrationRequest): OrchestrationRequest {
  const single = solo(c.mode);
  const tasks = single ? c.tasks.slice(0, 1) : c.tasks;
  return {
    ...c,
    summarize: !single && c.summarize,
    baseBranch: c.mode === 'worktrees' ? c.baseBranch : '',
    tasks: tasks.map((t, i) => ({
      ...t,
      ...(c.mode !== 'graph' && t.when ? { when: '' } : {}),
      dependsOn: c.mode === 'graph' || c.mode === 'worktrees' ? t.dependsOn : [],
      ...(workerSharesPath(c, i) ? { allowEdits: false, reviewEdits: false, nativeApproval: false } : {}),
    })),
  };
}
export function orchestrationReport(r: OrchestrationRun) {
  const reports = r.workers.map(
    (w, i) =>
      '### 工作者 ' +
      (i + 1) +
      ' · ' +
      (workerStatuses[w.status] ?? w.status) +
      (w.branch ? ' · ' + w.branch : '') +
      '\n' +
      (w.output || w.error || '没有输出'),
  );
  return ['## 编排结果', r.config.goal, r.summary || reports.join('\n\n')].join('\n\n');
}

export function orchestrationMessages(run: OrchestrationRun): ChatMessage[] {
  const { coordinator, sourceTab, workspacePath } = run.config;
  const agent = workerAgents.find((a) => a === coordinator.agent) ?? 'pi';
  const id = 'orchestration:' + run.id;
  const messages: ChatMessage[] = [];
  const assistant = { role: 'assistant' as const, agent, model: coordinator.model, sourceWorkspacePath: workspacePath };
  if (sourceTab && run.config.sourceMessage && !run.config.parentRunId && !run.manual && !run.legacy) {
    messages.push({
      ...assistant,
      id: id + ':workflow',
      markdown: '已创建编排 `' + run.id + '`，' + run.config.goal,
      timestamp: run.createdAt,
    });
  }
  if (sourceTab && run.config.autonomous && !run.config.parentRunId && !run.manual && !run.legacy) {
    if (!run.config.sourceMessage)
      messages.push({ id: id + ':goal', role: 'user', markdown: '/orchestration ' + run.config.goal, timestamp: run.createdAt });
    for (const message of run.messages ?? []) {
      const item = { id: id + ':' + message.id, markdown: message.body, timestamp: message.createdAt };
      if (message.type === 'directive' && message.from === 'user' && message.to === 'run:' + run.id)
        messages.push({ ...item, role: 'user' });
      if (message.type === 'coordinator_report' && message.from === 'run:' + run.id && message.to === 'tab:' + sourceTab)
        messages.push({
          ...assistant,
          id: id + ':' + message.createdAt,
          markdown: orchestrationReport({ ...run, summary: message.body }),
          timestamp: message.createdAt,
        });
      if (message.type === 'coordinator_note' && message.from === 'run:' + run.id && message.to === 'tab:' + sourceTab)
        messages.push({ ...item, ...assistant });
    }
  }
  if (run.completedAt)
    messages.push({
      ...assistant,
      id: id + ':' + run.completedAt,
      markdown: orchestrationReport(run),
      timestamp: run.completedAt,
    });
  return messages;
}

export function workerSharesPath(c: OrchestrationRequest, i: number) {
  if (!sharedParallel(c) || c.tasks[i]?.newWorktree) return false;
  const path = (t: WorkerTask) =>
    t.workspacePath || (t.projectPath && t.projectPath !== c.projectPath ? t.projectPath : c.workspacePath);
  const precedes = (a: number, b: number, seen = new Set<number>()): boolean => {
    if (c.mode !== 'graph' || seen.has(b)) return false;
    seen.add(b);
    return c.tasks[b]?.dependsOn?.some((dep) => dep === a || precedes(a, dep, seen)) ?? false;
  };
  return c.tasks.some((t, j) => j !== i && !t.newWorktree && path(t) === path(c.tasks[i]!) && !precedes(i, j) && !precedes(j, i));
}
// Older planners only provide task text. Recognize a named assignee at the
// start of a clause, without interpreting API, a file name or a quoted report.
function namedWorker(text: string) {
  const match =
    /^(?:\d+[.)、]\s*)?(?:(?:然后|接着|最后|先|再|请|让|交给|安排|由|使用|用|委托|ask|have|use)\s*)*@?(claude(?:\s+code)?|codex|pi|antigravity|agy)(?![a-z0-9_./-])/i.exec(
      text.trim(),
    );
  const id = match?.[1]?.toLowerCase();
  return id?.startsWith('claude') ? 'claude' : id === 'agy' ? 'antigravity' : id;
}

type WorkerCatalog = Partial<Record<AgentId, Model[]>>;

export function planTasks(draft: OrchestrationRequest, plan: OrchestrationPlan, catalog: WorkerCatalog = {}) {
  const named = draft.goal
    .split(/[，,；;。\n]/)
    .map(namedWorker)
    .filter(Boolean);
  const coordinator = draft.coordinator;
  return {
    mode: plan.mode,
    summarize: !solo(plan.mode),
    tasks: plan.prompts.map((prompt, i) => {
      const assignment = plan.assignments?.[i];
      const requested =
        assignment?.agent?.toLowerCase() || namedWorker(prompt) || (named.length === plan.prompts.length ? named[i] : undefined);
      const agent = workerAgents.find((id) => id === (requested || coordinator.agent));
      if (!agent) throw new Error('计划中包含不支持的智能体，请重新生成');
      const models = catalog[agent] ?? [];
      const specified = assignment?.model;
      const model = models.find((m) => m.value === specified) ?? models.find((m) => m.label === specified);
      const keep = coordinator.agent === agent && (!specified || specified === coordinator.model);
      const task = keep ? coordinator : defaultTask(agent, selectModel(model ? [model] : models));
      return {
        ...task,
        agent,
        model: model?.value || specified || task.model,
        effort: assignment?.effort || task.effort,
        surface: 'chat',
        prompt,
        allowEdits: false,
        reviewEdits: false,
        nativeApproval: false,
        dependsOn: plan.dependencies?.[i] ?? [],
      };
    }),
  };
}

export function workerModelIssue(task: WorkerTask, catalog: WorkerCatalog) {
  const agent = workerAgents.find((id) => id === task.agent);
  const models = agent && catalog[agent];
  if (!models?.length) return '此智能体不可用，请检查安装和登录状态或重新选择';
  const model = task.model ? models.find((m) => m.value === task.model) : (models.find((m) => m.default) ?? models[0]);
  if (!model || (task.fast && !model.fast) || (task.effort && task.effort !== 'default' && !model.efforts?.includes(task.effort)))
    return '所选模型或推理设置不可用，请重新选择';
  return '';
}
export function planIssue(plan: WorkerPlanning, catalog: WorkerCatalog) {
  const c = plan.draft;
  if (c.mode === 'worktrees' && !c.baseBranch) return '请在编辑计划中确认工作树的基础分支';
  if (!plan.ready || !c.goal.trim() || !c.tasks.length || c.tasks.some((t) => !t.prompt.trim()) || !workerGraphValid(c.tasks))
    return '请补充目标并核对任务依赖';
  for (const task of [c.coordinator, ...c.tasks]) {
    const problem = workerModelIssue(task, catalog);
    if (problem) return task.agent + ' · ' + problem;
  }
  return '';
}
export function planExecutionLabel(c: OrchestrationRequest) {
  if (c.tasks.length < 2) return '单项任务';
  if (c.mode === 'sequence' || c.concurrency === 1) return '按顺序执行';
  if (c.mode === 'parallel') return '可并行';
  // A DAG has a unique ordering only if each step has a single ready node.
  const completed = new Set<number>();
  while (completed.size < c.tasks.length) {
    const ready = c.tasks.flatMap((t, i) => (!completed.has(i) && (t.dependsOn ?? []).every((d) => completed.has(d)) ? [i] : []));
    if (!ready.length) return '请核对依赖';
    if (ready.length > 1) return '可并行';
    completed.add(ready[0]!);
  }
  return '按顺序执行';
}

export function workerGraphValid(tasks: WorkerTask[]) {
  const state = new Map<number, number>();
  function visit(i: number): boolean {
    const task = tasks[i];
    if (!task || !Number.isInteger(i) || state.get(i) === 1) return false;
    if (state.get(i) === 2) return true;
    state.set(i, 1);
    if (!(task.dependsOn ?? []).every(visit)) return false;
    state.set(i, 2);
    return true;
  }
  return tasks.every((_, i) => visit(i));
}

export function workerElapsed(start: number, end: number) {
  if (!start || end < start) return '';
  const seconds = Math.floor((end - start) / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  if (seconds < 60) return seconds + '秒';
  return (
    (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') + pad(Math.floor((seconds % 3600) / 60)) + ':' + pad(seconds % 60)
  );
}

// Each row is drawn once. A join stays at the greatest dependency depth,
// while its detail lists every incoming edge, including non-tree edges.
export function workerOrder(run: OrchestrationRun) {
  const rows: { index: number; depth: number }[] = [];
  const depth = new Map<number, number>();
  const visit = (index: number): number => {
    const existing = depth.get(index);
    if (existing !== undefined) return existing;
    const task = run.config.tasks[index];
    if (!task || !run.workers[index]) return -1;
    depth.set(index, 0);
    const parent = task.parentId ? run.tasks?.findIndex((row) => row.id === task.parentId) : -1;
    const parents = [...(task.dependsOn ?? [])];
    if (parent !== undefined && parent >= 0) parents.push(parent);
    const level = 1 + Math.max(-1, ...parents.map(visit));
    depth.set(index, level);
    rows.push({ index, depth: level });
    return level;
  };
  run.workers.forEach((_, index) => visit(index));
  return rows;
}
