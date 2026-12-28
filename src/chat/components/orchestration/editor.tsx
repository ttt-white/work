import { lazy, Suspense } from 'react';
const Workflows = lazy(() => import('./workflows'));
import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { GitBranch, LoaderCircle, Plus, Send, Trash2, WandSparkles } from 'lucide-react';
import { NumberField } from '@/chat/ui/number-field';
import { isRemote } from '@/chat/lib/remote-window';
import { AGENT_ORDER } from '@/chat/data';
import {
  planTasks,
  workerModelIssue,
  workerGraphValid,
  workerSharesPath,
  workerAgents,
  sharedParallel,
  solo,
  workerModes,
  workerModeHelp,
  type WorkerMode,
  safeWorkerOptions,
  updateWorkerDraft,
  withoutTask,
} from '@/chat/lib/orchestration';
import { shortPath } from '@/chat/lib/automations';
import { branchOptions } from '@/chat/lib/source-control';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { SearchPicker } from '@/chat/ui/search-picker';
import { SelectField } from '@/chat/ui/select';
import { Switch } from '@/chat/ui/switch';
import { Textarea } from '@/chat/ui/textarea';
import { AppService, type OrchestrationRequest, type OrchestrationRun, type WorkerTask } from '@/mygo';
import { SetupConsent, WorkerPlacement } from './placement';
import { AgentLaunchPicker } from '../automations/agent-picker';
import { Field } from '../automations/editor-fields';
import { useProjectPickerItems } from '../automations/editor-settings';
import { Decision, hint, message } from '../automations/shared';

export function WorkerModel({
  task,
  patch,
  coordinator = false,
  lockedAgent = false,
}: {
  coordinator?: boolean;
  task: WorkerTask;
  patch: (p: Partial<WorkerTask>) => void;
  lockedAgent?: boolean;
}) {
  const { shell } = useShell();
  const agent = AGENT_ORDER.find((k) => k === task.agent);
  const model = agent ? shell.catalog[agent].find((m) => m.value === task.model) : undefined;
  const title = [model?.label || task.model || '默认模型', task.effort, task.fast && '快速'].filter(Boolean).join(' · ');
  const modelId = model?.label && model.label !== task.model ? task.model : undefined;
  return (
    <div className="grid min-w-0 gap-1">
      <AgentLaunchPicker
        allowedAgents={workerAgents}
        c={{ ...task, surface: task.surface ?? 'chat', extraAgentArgs: '' }}
        update={({ agent, model, fast, effort, surface }) =>
          patch({
            surface: surface ?? task.surface ?? 'chat',
            agent: agent ?? task.agent,
            model: model ?? task.model,
            fast: fast ?? task.fast,
            effort: effort ?? task.effort,
            ...((agent && agent !== task.agent) || (surface && surface !== task.surface)
              ? { allowEdits: false, reviewEdits: false, nativeApproval: false }
              : {}),
          })
        }
        chatOnly={coordinator}
        hidePermissions
        lockedAgent={lockedAgent}
      />
      <div className="text-muted-foreground truncate text-xs" title={modelId} ref={titleOnOverflow(modelId ? undefined : title)}>
        {title}
      </div>
    </div>
  );
}
function taskPermission(t: WorkerTask) {
  return t.nativeApproval ? 'native' : t.allowEdits ? 'edit' : t.reviewEdits ? 'review' : 'read';
}
export function WorkerPermission({
  task,
  patch,
  approval,
  blocked,
  idx,
}: {
  task: WorkerTask;
  patch: (p: Partial<WorkerTask>) => void;
  approval: boolean;
  blocked: boolean;
  idx: number;
}) {
  const editable = task.agent !== 'antigravity' || task.surface !== 'terminal';
  const native = task.agent !== 'pi' && editable;
  const options = [
    { value: 'read', label: editable ? '只读' : '沿用终端设置' },
    ...(native ? [{ value: 'native', label: '原生审批（由我确认）' }] : []),
    { value: 'edit', label: task.agent === 'codex' ? '允许工作区写入' : '允许编辑文件' },
    ...(approval ? [{ value: 'review', label: '请求协调者批准编辑' }] : []),
  ];
  return (
    <SelectField
      size="sm"
      className="w-auto max-w-full text-xs"
      label={'工作者 ' + (idx + 1) + ' 权限'}
      value={taskPermission(task)}
      options={options}
      disabled={blocked || !editable}
      change={(value) =>
        patch({ allowEdits: value === 'edit', reviewEdits: value === 'review', nativeApproval: value === 'native' })
      }
    />
  );
}
export function OrchestrationEditor({
  catalog,
  autoPlan,
  initial,
  approval,
  started,
  setBusy,
  changed,
  originPath,
}: {
  autoPlan: boolean;
  catalog: WorktreeCatalog;
  initial: OrchestrationRequest;
  approval: boolean;
  started: (r: OrchestrationRun) => void;
  setBusy: (value: boolean) => void;
  changed: () => void;
  originPath: string;
}) {
  const [draft, edit] = useState(initial);
  const [templates, showTemplates] = useState(false);

  const [planned, setPlanned] = useState(!!initial.previewId && !!initial.tasks[0]?.prompt);
  const attempted = useRef(false);
  const [replacePlan, confirmReplace] = useState(false);
  const [error, fail] = useState(''),
    [pending, pendingAction] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const { shell } = useShell();
  const projects = useProjectPickerItems(catalog);
  const board = catalog.data?.boards.find((b) => b.repositoryPath === draft.projectPath);
  const project = shell.workspace.recent.find((p) => p.path === draft.projectPath);
  const branches = branchOptions(board?.branches ?? []);
  const base = draft.baseBranch || board?.defaultBase || branches[0]?.ref || '';
  const single = solo(draft.mode),
    separate = draft.mode === 'worktrees',
    parallel = sharedParallel(draft);
  const shownTasks = single ? draft.tasks.slice(0, 1) : draft.tasks;
  const rows = [
    ...(project ? [{ id: project.path, label: project.branch || project.name, keywords: [project.path] }] : []),
    ...(board?.worktrees
      .filter((t) => t.path !== project?.path)
      .map((t) => ({ id: t.path, label: t.name || t.branch || shortPath(t.path), keywords: [t.path, t.branch] })) ?? []),
  ];
  const paths = draft.mode === 'worktree-handoff' ? rows.filter((t) => t.id !== originPath) : rows;
  const update = (patch: Partial<OrchestrationRequest>) => {
    changed();
    fail('');
    edit((prev) => updateWorkerDraft(prev, patch));
  };
  const updateTask = (i: number, p: Partial<WorkerTask>) =>
    update({ tasks: draft.tasks.map((t, j) => (i === j ? { ...t, ...p } : t)) });
  const add = () => update({ tasks: [...draft.tasks, { ...draft.coordinator, prompt: '', dependsOn: [] }] });
  const chooseMode = (mode: string) => {
    if (mode === draft.mode) return;
    const workspacePath =
      mode === 'worktree-handoff' ? (rows.find((r) => r.id !== originPath)?.id ?? '') : draft.workspacePath || draft.projectPath;
    update({ mode, workspacePath });
  };
  const run = async (plan: boolean) => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    pendingAction(plan ? 'plan' : 'dispatch');
    fail('');
    try {
      const config = safeWorkerOptions({ ...draft, baseBranch: separate ? base : '' });
      if (plan) {
        const result = await AppService.planOrchestration.with({ signal: abort.signal })(config);
        if (!abort.signal.aborted) {
          update(planTasks(draft, result, shell.catalog));
          setPlanned(true);
        }
      } else {
        const result = await AppService.startOrchestration(config);
        started(result);
        if (separate || draft.tasks.some((t) => t.newWorktree)) catalog.refresh();
      }
    } catch (e) {
      if (!abort.signal.aborted) fail(message(e));
    } finally {
      controller.current = null;
      pendingAction('');
      setBusy(false);
    }
  };
  const ready =
    !isRemote && !!draft.goal.trim() && !!draft.projectPath && !!draft.workspacePath && !!project && !shell.workspaceBusy;
  const coordinatorIssue = workerModelIssue(draft.coordinator, shell.catalog);
  const missingDependency =
    draft.mode === 'graph' && shownTasks.some((task) => task.when === 'failure' && !task.dependsOn?.length);
  const graphValid = !(separate || draft.mode === 'graph') || workerGraphValid(shownTasks);
  const valid =
    ready &&
    graphValid &&
    !missingDependency &&
    !coordinatorIssue &&
    (!separate || !!base) &&
    (single || shownTasks.every((t) => t.prompt.trim())) &&
    shownTasks.every(
      (t) => !workerModelIssue(t, shell.catalog) && (!t.reviewEdits || approval) && (!t.newWorktree || t.baseBranch),
    );
  const initialPlan = useEffectEvent(() => {
    if (!attempted.current && !controller.current) {
      attempted.current = true;
      void run(true);
    }
  });
  useEffect(() => {
    if (!autoPlan || !ready || attempted.current) return;
    const timer = window.setTimeout(() => initialPlan(), 0);
    return () => window.clearTimeout(timer);
  }, [autoPlan, ready]);
  const generate = () => {
    if (
      draft.tasks.length > 1 ||
      draft.tasks.some((task) => task.prompt.trim() || task.allowEdits || task.reviewEdits || task.nativeApproval)
    )
      confirmReplace(true);
    else void run(true);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-orchestration-editor="">
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="grid min-w-0 gap-4 @min-[680px]/workers:grid-cols-[minmax(0,1fr)_252px]" inert={!!pending}>
          <div className="grid min-w-0 auto-rows-min gap-4">
            {isRemote && (
              <p role="alert" className="text-destructive text-sm">
                编排只支持本机项目，请返回本地主机。
              </p>
            )}
            {planned && (
              <p role="status" className="text-muted-foreground text-xs">
                已生成可编辑计划。请核对依赖、工作区和权限，确认后开始执行。
              </p>
            )}
            {!isRemote && !draft.parentRunId && !draft.followUp && (
              <>
                <Button size="xs" variant="outline" aria-expanded={templates} onClick={() => showTemplates(!templates)}>
                  工作流模板
                </Button>
                {templates && (
                  <Suspense fallback={<p>正在加载模板…</p>}>
                    <Workflows key={draft.projectPath} draft={draft} apply={update} />
                  </Suspense>
                )}
              </>
            )}
            <Field label="目标">
              <Textarea
                autoFocus
                rows={3}
                value={draft.goal}
                aria-label="编排目标"
                placeholder="描述要交接的任务，或让协调者拆分工作…"
                className="max-h-48 resize-y"
                onChange={(event) => update({ goal: event.target.value })}
              />
            </Field>
            {(draft.context || initial.context) && (
              <Field label="交接上下文" help="只带入最近的文字消息。可以删改后再派发。">
                <Textarea
                  rows={3}
                  aria-label="交接上下文"
                  className="max-h-52 resize-y text-xs md:text-xs"
                  value={draft.context}
                  onChange={(event) => update({ context: event.target.value })}
                />
              </Field>
            )}
            {!draft.followUp && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">工作者 · {shownTasks.length}</span>
                <Button size="sm" variant="outline" aria-label="生成计划" disabled={!ready} onClick={generate}>
                  <WandSparkles className="size-3.5" />
                  生成计划
                </Button>
              </div>
            )}
            {shownTasks.map((task, i) => {
              const patch = (p: Partial<WorkerTask>) => updateTask(i, p);
              const issue = workerModelIssue(task, shell.catalog);
              return (
                <section key={i} data-worker-task={i} className="grid min-w-0 gap-3 rounded-lg bg-(--work-field) p-3">
                  <header className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">工作者 {i + 1}</span>
                    <div className="flex min-w-0 items-center gap-1">
                      <WorkerPermission
                        task={task}
                        idx={i}
                        patch={patch}
                        approval={approval}
                        blocked={workerSharesPath(draft, i)}
                      />
                      {shownTasks.length > 1 && (
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={'移除工作者 ' + (i + 1)}
                          onClick={() => update({ tasks: withoutTask(draft.tasks, i) })}
                        >
                          <Trash2 />
                        </Button>
                      )}
                    </div>
                  </header>
                  {draft.mode === 'graph' && (
                    <SelectField
                      label={'步骤 ' + (i + 1) + ' 执行条件'}
                      value={task.when || 'success'}
                      options={{ success: '前置成功', failure: '前置失败', always: '前置结束后始终执行' }}
                      change={(v) => patch({ when: v === 'success' ? '' : v })}
                    />
                  )}
                  <WorkerModel task={task} patch={patch} lockedAgent={draft.followUp} />
                  {task.nativeApproval && (
                    <p className={hint}>
                      {task.surface === 'terminal'
                        ? '终端需要操作时，在原聊天核对画面并手动选择按键。'
                        : '按智能体的权限设置运行。需要你确认的操作会显示在原聊天中，协调者不能代为批准。'}
                    </p>
                  )}
                  {task.allowEdits && task.agent === 'codex' && (
                    <p className={hint}>Codex 可在工作区沙箱内写入文件和运行命令。</p>
                  )}
                  {issue && (
                    <p role="alert" className="text-destructive text-xs">
                      {task.agent} · {issue}
                    </p>
                  )}
                  {!single && !separate && (
                    <WorkerPlacement
                      catalog={catalog}
                      projectPath={draft.projectPath}
                      workspacePath={draft.workspacePath}
                      task={task}
                      index={i}
                      patch={patch}
                    />
                  )}
                  <Textarea
                    aria-label={'工作者 ' + (i + 1) + ' 的任务'}
                    className="max-h-48 resize-y"
                    value={task.prompt}
                    placeholder={single ? '留空时使用编排目标' : '说明本阶段的任务和验收条件…'}
                    rows={2}
                    onChange={(event) => patch({ prompt: event.target.value })}
                  />
                  {(draft.mode === 'graph' || separate) && shownTasks.length > 1 && (
                    <div className="text-muted-foreground flex flex-wrap items-center gap-3 text-xs">
                      等待完成
                      {shownTasks.map((_, j) =>
                        i === j ? null : (
                          <label key={j} className="flex items-center gap-1.5">
                            <Checkbox
                              aria-label={'工作者 ' + (i + 1) + ' 依赖工作者 ' + (j + 1)}
                              checked={task.dependsOn.includes(j)}
                              onCheckedChange={(yes) =>
                                patch({
                                  dependsOn: yes === true ? [...task.dependsOn, j] : task.dependsOn.filter((k) => k !== j),
                                })
                              }
                            />
                            工作者 {j + 1}
                          </label>
                        ),
                      )}
                    </div>
                  )}
                </section>
              );
            })}
            {!single && (
              <Button variant="outline" size="sm" disabled={draft.tasks.length >= 16} onClick={add}>
                <Plus />
                添加工作者
              </Button>
            )}
          </div>
          <aside className="order-first grid min-w-0 auto-rows-min gap-4 @min-[680px]/workers:order-last">
            {!draft.followUp && (
              <Field label="编排方式">
                <SelectField label="编排方式" options={workerModes} value={draft.mode} change={chooseMode} />
                <p className={hint}>{workerModeHelp[draft.mode as WorkerMode]}</p>
              </Field>
            )}
            {!draft.parentRunId && (
              <Field label="项目">
                <SearchPicker
                  label="项目"
                  value={draft.projectPath}
                  items={projects}
                  placeholder="搜索项目…"
                  empty="请先添加项目"
                  change={(id) => update({ projectPath: id, workspacePath: id, baseBranch: '', context: '' })}
                />
              </Field>
            )}
            {draft.followUp ? (
              <div className="text-muted-foreground text-xs break-all">继续在 {draft.workspacePath} 工作</div>
            ) : (
              <Field label={separate ? '基础分支' : '目标工作区'}>
                {separate ? (
                  <SearchPicker
                    label="基础分支"
                    placeholder="搜索分支…"
                    value={base}
                    items={branches.map((b) => ({ id: b.ref, label: b.label, icon: <GitBranch /> }))}
                    change={(baseBranch) => update({ baseBranch })}
                    empty="当前项目没有可用的 Git 分支"
                  />
                ) : (
                  <SearchPicker
                    label="目标工作区"
                    placeholder="搜索工作区…"
                    value={draft.workspacePath}
                    items={paths}
                    empty="没有其他可用工作区"
                    missing={draft.workspacePath ? shortPath(draft.workspacePath) : '选择目标工作区'}
                    change={(workspacePath) => update({ workspacePath })}
                  />
                )}
              </Field>
            )}
            {parallel && <p className={hint}>同一目录的编辑任务需按依赖顺序执行。并行编辑请使用独立工作树。</p>}
            {separate && <p className={hint}>结束后保留各工作树，不会自动合并、推送或发布变更。</p>}
            {coordinatorIssue && (
              <p role="alert" className="text-destructive text-xs">
                协调者 · {coordinatorIssue}
              </p>
            )}
            {!draft.followUp && (
              <Field
                label="协调者"
                help={
                  draft.sourceThread
                    ? '确认后在当前 Codex 线程协调。编辑交接上下文将改用独立线程。'
                    : '确认后可在原聊天中追加要求、调整分工或继续任务。'
                }
              >
                <WorkerModel
                  coordinator
                  task={draft.coordinator}
                  patch={(patch) => update({ coordinator: { ...draft.coordinator, ...patch } })}
                />
              </Field>
            )}
            {separate && (
              <SetupConsent
                project={draft.projectPath}
                base={base}
                hash={draft.setupHash ?? ''}
                change={(setupHash) => update({ setupHash })}
                group
              />
            )}
            {!single && (
              <label className="flex items-center justify-between gap-2 text-sm">
                最大并发数
                <NumberField
                  min={1}
                  max={16}
                  value={draft.concurrency ?? 4}
                  label="最大并发数"
                  onChange={(n) => update({ concurrency: n ?? 4 })}
                />
              </label>
            )}
            <div className="space-y-1">
              <label className="flex items-center justify-between gap-2 text-sm">
                自主协调
                <Switch
                  checked={!!draft.autonomous}
                  aria-label="自主协调"
                  onCheckedChange={(autonomous) => update({ autonomous })}
                />
              </label>
              <p className={hint}>
                {draft.autonomous
                  ? '确认后，协调者可通过命令行派发任务、答复提问、追加检查并汇总结果。新增项目、智能体或权限需再次确认。'
                  : '只按你指定的分工和依赖执行，遇到需要决定的问题会等你答复。'}
              </p>
            </div>
            {!draft.autonomous && !single && (
              <label className="flex items-center justify-between gap-2 text-sm">
                完成后汇总结果
                <Switch
                  checked={draft.summarize}
                  aria-label="完成后汇总结果"
                  onCheckedChange={(summarize) => update({ summarize })}
                />
              </label>
            )}
          </aside>
        </div>
      </div>
      <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
        {missingDependency && (
          <p role="alert" className="text-destructive mr-auto text-xs">
            失败处理步骤需要前置任务。
          </p>
        )}
        {!graphValid && (
          <p role="alert" className="text-destructive mr-auto text-xs">
            依赖形成循环，请调整任务关系。
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive mr-auto min-w-0 text-xs wrap-anywhere">
            {error}
          </p>
        )}
        {pending === 'plan' && (
          <Button size="sm" variant="ghost" onClick={() => controller.current?.abort()}>
            取消规划
          </Button>
        )}
        <Button size="sm" disabled={!valid || !!pending} onClick={() => void run(false)}>
          {pending ? <LoaderCircle className="animate-spin" /> : <Send />}
          {pending === 'plan' ? '正在规划…' : pending ? '正在派发…' : draft.followUp ? '继续工作' : '确认并开始编排'}
        </Button>
      </div>
      {replacePlan && (
        <Decision
          title="重新生成计划？"
          confirm="重新生成"
          onCancel={() => confirmReplace(false)}
          onConfirm={() => {
            confirmReplace(false);
            void run(true);
          }}
        >
          生成成功后会替换所有工作者、任务和依赖关系。当前目标与交接上下文会保留。
        </Decision>
      )}
    </div>
  );
}
