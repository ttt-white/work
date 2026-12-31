import type { OrchestrationRequest, WorkerTask } from '../../../../mygo.ts';
import { defaultTask, workerAgents, workerGraphValid } from './orchestration.ts';
export type Workflow = { version: 1; name: string; goal: string; criteria: string; concurrency: number; tasks: WorkerTask[] };
export const presets = [
  ['新功能开发', '需求分析', '实现功能', '测试', '审查', '整理验收证据'],
  ['Bug 修复', '复现', '定位根因', '修复', '回归测试'],
  ['全仓库 Review', '模块分析', '问题汇总', '整理人工确认清单'],
  ['性能优化', '基准测试', '实施优化', '优化前后对比'],
  ['发布检查', '类型检查', '单元测试', '构建', '草拟发布说明'],
  ['每日工作总结', '汇总 Git 变更', '核对任务记录', '生成工作报告'],
] as const;
export function presetWorkflow([name, ...steps]: (typeof presets)[number], role: WorkerTask): Workflow {
  return {
    version: 1,
    name,
    goal: name + ' · {{需求}}',
    criteria: '列出每项验证证据、未解决问题和需要人工确认的事项。',
    concurrency: 4,
    tasks: steps.map((prompt, i) => ({ ...defaultTask(role.agent), model: role.model, prompt, dependsOn: i ? [i - 1] : [] })),
  };
}
export function parseWorkflow(raw: string): Workflow {
  const invalid = new Error('请检查模板版本、步骤、模型与依赖关系');
  if (raw.length > 262144) throw invalid;
  const w = JSON.parse(raw) as Workflow;
  if (
    w?.version !== 1 ||
    typeof w.name !== 'string' ||
    !w.name.trim() ||
    w.name.length > 160 ||
    typeof w.criteria !== 'string' ||
    typeof w.goal !== 'string' ||
    !w.goal.trim() ||
    !Number.isInteger(w.concurrency) ||
    w.concurrency < 1 ||
    w.concurrency > 16 ||
    !Array.isArray(w.tasks) ||
    !w.tasks.length ||
    w.tasks.length > 16
  )
    throw invalid;
  const tasks = w.tasks.map((t) => {
    if (
      !t ||
      !workerAgents.some((a) => a === t.agent) ||
      typeof t.prompt !== 'string' ||
      !t.prompt.trim() ||
      typeof t.model !== 'string' ||
      !Array.isArray(t.dependsOn) ||
      !['', 'always', 'failure'].includes(t.when ?? '') ||
      (t.when === 'failure' && !t.dependsOn.length)
    )
      throw invalid;
    return {
      ...defaultTask(t.agent),
      model: t.model,
      prompt: t.prompt,
      effort: typeof t.effort === 'string' ? t.effort : '',
      when: t.when ?? '',
      dependsOn: [...new Set(t.dependsOn)],
    };
  });
  if (!workerGraphValid(tasks)) throw invalid;
  return { version: 1, name: w.name.trim(), criteria: w.criteria, goal: w.goal, concurrency: w.concurrency, tasks };
}
export function fromPlan(d: OrchestrationRequest, name: string, criteria: string) {
  const suffix = '\n验收条件：' + criteria;
  const graph = d.mode === 'graph';
  return parseWorkflow(
    JSON.stringify({
      version: 1,
      name,
      goal: criteria && d.goal.endsWith(suffix) ? d.goal.slice(0, -suffix.length) : d.goal,
      criteria,
      concurrency: d.concurrency || 4,
      tasks: (d.mode === 'handoff' || d.mode === 'worktree-handoff' ? d.tasks.slice(0, 1) : d.tasks).map((t, i) => ({
        ...t,
        prompt: t.prompt || d.goal,
        when: graph ? t.when : '',
        dependsOn: d.mode === 'sequence' && i ? [i - 1] : graph || d.mode === 'worktrees' ? (t.dependsOn ?? []) : [],
      })),
    }),
  );
}
export function variables(w: Workflow) {
  return [
    ...new Set(
      [w.goal, w.criteria, ...w.tasks.map((t) => t.prompt)].flatMap((s) =>
        Array.from(s.matchAll(/\{\{([^{}]+)\}\}/gu), (m) => m[1]!),
      ),
    ),
  ];
}
export function workflowText(w: Workflow) {
  return w.tasks
    .map((t, i) =>
      [
        String(i + 1) + '. ' + t.prompt,
        t.agent + ' ' + (t.model || '默认模型'),
        t.dependsOn.length ? '依赖 ' + t.dependsOn.map((n) => n + 1).join(',') : '独立',
        t.when === 'failure' ? '前置失败时' : t.when === 'always' ? '前置结束后始终执行' : '前置成功时',
      ].join(' · '),
    )
    .join('\n');
}
export function expandWorkflow(w: Workflow, values: Record<string, string>, project: string) {
  const replace = (s: string) =>
    s.replace(/\{\{([^{}]+)\}\}/gu, (_, k: string) => {
      const value = k === '项目' ? project : Object.hasOwn(values, k) ? values[k] : '';
      if (!value?.trim()) throw new Error('请填写参数 ' + k);
      return value;
    });
  return {
    goal: replace(w.goal) + (w.criteria ? '\n验收条件：' + replace(w.criteria) : ''),
    previewId: '',
    sourceMessage: '',
    parentRunId: '',
    parentWorkerId: '',
    followUp: false,
    baseBranch: '',
    mode: 'graph',
    autonomous: false,
    summarize: false,
    context: '',
    concurrency: w.concurrency,
    tasks: w.tasks.map((t) => ({ ...t, prompt: replace(t.prompt), dependsOn: [...t.dependsOn] })),
  };
}
