import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { RunContext } from '../lib/run-context';
import { useWorkerFeed } from '@/chat/features/orchestration/lib/use-worker-feed';
import { WorkerTerminalPrompt } from './terminal-prompt';
import { WorkerPlacement } from './placement';
import { useContext, useState } from 'react';
import { ArrowUpRight, ChevronRight, CornerDownRight, Send, SquareTerminal, RotateCcw, Pause, Play } from 'lucide-react';
import { AppService, type OrchestrationRun, type WorkerGate, type WorkerTask } from '@/mygo';
import { useShell } from '@/chat/store';
import { useOperation } from '@/chat/shared/lib/use-operation';
import { Button } from '@/chat/ui/button';
import { Textarea } from '@/chat/ui/textarea';
import { Checkbox } from '@/chat/ui/checkbox';
import { AgentLabel, Decision, hint } from '../../automations/components/shared';
import { workerGraphValid, workerStatuses, defaultTask, workerModelIssue } from '@/chat/features/orchestration/lib/orchestration';
import { WorkerModel, WorkerPermission } from './editor';

export function DecisionGate({ runId, gate, refresh }: { runId: string; gate: WorkerGate; refresh: () => void }) {
  const [value, set] = useState('');
  const op = useOperation(refresh);
  const t = gate.proposal;
  const resolve = (answer: string) => void op.run(() => AppService.resolveOrchestrationGate(runId, gate.id, answer));
  return (
    <section data-worker-gate={gate.id} className="bg-card grid min-w-0 gap-2 rounded-lg border border-amber-500/40 p-3 text-sm">
      <div className="text-muted-foreground text-xs font-medium">{gate.kind === 'scope' ? '确认新的执行范围' : '需要决定'}</div>
      <p className="wrap-anywhere whitespace-pre-wrap select-text">{gate.question}</p>
      {t && (
        <div className="text-muted-foreground grid min-w-0 gap-1 text-xs wrap-anywhere select-text">
          <span>项目 · {t.projectPath || '当前项目'} </span>
          <span>工作区 · {t.newWorktree ? '新工作树，基础分支 ' + t.baseBranch : t.workspacePath || '当前工作区'}</span>
          <span>
            智能体 · {t.agent} / {t.model} · {t.surface === 'terminal' ? '终端' : '聊天'}
          </span>
          <span>
            权限 ·{' '}
            {t.nativeApproval
              ? '原生审批（由用户确认）'
              : t.allowEdits
                ? '允许编辑'
                : t.reviewEdits
                  ? '协调者审批编辑'
                  : t.agent === 'antigravity' && t.surface === 'terminal'
                    ? '沿用 Antigravity 终端设置'
                    : '只读'}
          </span>
          {t.setupHash && (
            <>
              <span>初始化脚本 · {t.setupHash}</span>
              <pre className="bg-muted max-h-40 overflow-auto rounded-md p-2 whitespace-pre-wrap select-text">
                {gate.setupCommand || '脚本内容不可用，请拒绝本次请求'}
              </pre>
            </>
          )}
        </div>
      )}
      {gate.resolvedAt ? (
        <span className={hint}>已决定 · {gate.resolution}</span>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {gate.options?.length ? (
            gate.options.map((option) => (
              <Button
                size="sm"
                disabled={op.busy || (option === 'allow' && !!t?.setupHash && !gate.setupCommand)}
                variant={option === 'allow' ? 'default' : 'outline'}
                key={option}
                onClick={() => resolve(option)}
              >
                {option === 'allow' ? '确认新增范围' : option === 'deny' ? '拒绝' : option}
              </Button>
            ))
          ) : (
            <>
              <Textarea aria-label="输入决定" rows={2} value={value} onChange={(e) => set(e.target.value)} />
              <Button size="sm" disabled={op.busy || !value.trim()} onClick={() => resolve(value)}>
                提交决定
              </Button>
            </>
          )}
        </div>
      )}
      {op.error && (
        <p role="alert" className="text-destructive text-xs">
          {op.error}
        </p>
      )}
    </section>
  );
}

export function Intervention({ run, to, refresh }: { run: OrchestrationRun; to: string; refresh: () => void }) {
  const [body, set] = useState('');
  const op = useOperation(refresh);
  const send = (interrupt: boolean) =>
    void op
      .run(() => AppService.sendOrchestrationMessage(run.id, to, body, interrupt))
      .then((ok) => {
        if (ok) set('');
      });
  return (
    <details className="text-xs">
      <summary className="text-muted-foreground hover:text-foreground cursor-pointer">
        {to === '@all' ? '给所有工作者发消息' : '追加指令'}
      </summary>
      <Textarea
        className="my-2"
        aria-label="追加指令"
        rows={2}
        value={body}
        placeholder="补充约束或反馈…"
        onChange={(e) => set(e.target.value)}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="xs" variant="outline" disabled={op.busy || !body.trim()} onClick={() => send(true)}>
          尝试中断并发送
        </Button>
        <Button size="xs" disabled={op.busy || !body.trim()} onClick={() => send(false)}>
          <Send />
          排队发送
        </Button>
      </div>
      {op.error && (
        <p role="alert" className="text-destructive">
          {op.error}
        </p>
      )}
    </details>
  );
}

export function ChangeTask({ run, index, refresh }: { run: OrchestrationRun; index?: number; refresh: () => void }) {
  const settings = useContext(RunContext);
  const existing = index === undefined ? undefined : run.config.tasks[index];
  const [original, remember] = useState('');
  const stale = !!original && original !== JSON.stringify(existing);
  const [task, set] = useState<WorkerTask>(
    () => existing ?? { ...defaultTask(run.config.coordinator.agent || 'pi'), model: run.config.coordinator.model },
  );
  const op = useOperation(refresh);
  const [open, toggle] = useState(false);
  const edit = (patch: Partial<WorkerTask>) => set((t) => ({ ...t, ...patch }));
  const graph = run.config.tasks.slice();
  graph[index ?? graph.length] = task;
  const { shell } = useShell();
  const modelIssue = workerModelIssue(task, shell.catalog);
  const valid = workerGraphValid(graph) && !stale && !modelIssue;
  const save = async () => {
    if (
      await op.run(() =>
        AppService.editOrchestrationTask(
          run.id,
          index === undefined ? '' : (run.tasks?.[index]?.id ?? ''),
          run.revision ?? 0,
          task,
        ),
      )
    ) {
      toggle(false);
      if (!existing) set({ ...task, prompt: '', dependsOn: [] });
    }
  };
  if (!open)
    return (
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          if (existing) {
            set(existing);
            remember(JSON.stringify(existing));
          }
          toggle(true);
        }}
      >
        {existing ? '调整待办' : '添加任务'}
      </Button>
    );
  return (
    <section className="border-border grid min-w-0 gap-2 rounded-lg border p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{existing ? '调整待办' : '添加任务'}</span>
        <WorkerPermission
          task={task}
          patch={edit}
          idx={index ?? run.workers.length}
          approval={!!settings?.approval}
          blocked={false}
        />
      </div>
      <WorkerModel
        task={task}
        patch={(patch) => edit({ ...patch, allowEdits: false, reviewEdits: false, nativeApproval: false })}
      />
      {settings && run.config.mode !== 'worktrees' && (
        <WorkerPlacement
          task={task}
          catalog={settings.catalog}
          projectPath={run.config.projectPath}
          workspacePath={run.config.workspacePath}
          index={index ?? run.workers.length}
          patch={edit}
        />
      )}
      <Textarea rows={2} aria-label="任务说明" value={task.prompt} onChange={(e) => edit({ prompt: e.target.value })} />
      <div className="flex flex-wrap gap-3">
        等待完成
        {run.config.tasks.map((_, i) =>
          i === index ? null : (
            <label key={i} className="flex items-center gap-1">
              <Checkbox
                checked={task.dependsOn.includes(i)}
                onCheckedChange={(yes) =>
                  edit({ dependsOn: yes ? [...task.dependsOn, i] : task.dependsOn.filter((x) => x !== i) })
                }
              />
              任务 {i + 1}
            </label>
          ),
        )}
      </div>
      {!valid && (
        <p role="alert" className="text-destructive">
          {stale ? '待办已在其他窗口改变，请取消并重新编辑。' : modelIssue || '任务依赖形成循环'}
        </p>
      )}
      <p className="text-muted-foreground">
        {task.projectPath || run.config.projectPath} ·{' '}
        {task.nativeApproval ? '原生审批' : task.allowEdits ? '允许编辑' : task.reviewEdits ? '协调者审批' : '只读'} ·{' '}
        {task.surface === 'terminal' ? '终端' : '聊天'}
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="xs" onClick={() => toggle(false)}>
          取消
        </Button>
        <Button
          size="xs"
          disabled={!valid || op.busy || !task.prompt.trim() || (task.reviewEdits && !settings?.approval)}
          onClick={() => void save()}
        >
          确认并调度
        </Button>
      </div>
      {op.error && <p className="text-destructive">{op.error}</p>}
    </section>
  );
}
const modes: Record<string, string> = {
  new: '新建会话',
  context: '交接上下文新建',
  resumed: '原生会话已恢复',
  reused: '已复用空闲终端',
  attached: '已连接用户终端',
};
export function HoldTask({
  run,
  index,
  disabled,
  onChange,
}: {
  run: OrchestrationRun;
  index: number;
  disabled: boolean;
  onChange: (hold: boolean) => void;
}) {
  const w = run.workers[index]!,
    task = run.tasks?.[index];
  const held = !!task?.held;
  if (
    !task ||
    w.completedAt ||
    run.manual ||
    run.legacy ||
    w.attached ||
    (w.status !== 'queued' && (run.config.tasks[index]?.surface === 'terminal' || !['running', 'paused'].includes(w.status)))
  )
    return null;
  const label = (held ? '恢复' : '暂停') + '工作者 ' + (index + 1);
  return (
    <Button variant="ghost-muted" size="icon-xs" aria-label={label} disabled={disabled} onClick={() => onChange(!held)}>
      {held ? <Play /> : <Pause />}
    </Button>
  );
}

export function AttemptControls({ run, index, refresh }: { run: OrchestrationRun; index: number; refresh: () => void }) {
  const w = run.workers[index]!;
  const task = run.config.tasks[index]!;
  const op = useOperation(refresh);
  const { actions } = useShell();
  const [confirm, set] = useState(false);
  const retryable =
    (!w.terminalId || !!w.closedAt) &&
    w.stopReason !== 'abandoned' &&
    !!w.dispatchId &&
    !!w.completedAt &&
    w.status !== 'completed' &&
    !w.takenOver &&
    !run.legacy;
  const attempts = run.dispatches?.filter((d) => d.taskId === w.taskId) ?? [];
  const settings = useContext(RunContext);
  const children = useWorkerFeed().filter((row) => row.parentRunId === run.id && row.parentWorkerId === w.id);
  const retry = () =>
    void op
      .run(() =>
        AppService.retryOrchestrationTask(
          run.id,
          w.taskId!,
          w.dispatchId!,
          w.status === 'paused' || w.status === 'cancelled' || w.stopReason === 'lost',
        ),
      )
      .then(() => set(false));
  return (
    <div className="text-muted-foreground grid min-w-0 gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {task.surface === 'terminal' ? '终端' : '聊天'}
        {w.attempt ? <span>第 {w.attempt} 次派发</span> : null}
        {w.sessionMode && <span>{modes[w.sessionMode]}</span>}
        {w.takenOver && <span>用户已接管</span>}
        <HoldTask
          run={run}
          index={index}
          disabled={op.busy}
          onChange={(hold) => void op.run(() => AppService.holdOrchestrationTask(run.id, w.taskId!, hold))}
        />
        {w.terminalId && w.owned && !w.closedAt && w.status !== 'interacting' && (
          <Button
            size="xs"
            variant="outline"
            disabled={op.busy}
            onClick={() => void op.run(() => actions.adoptWorkerTerminal(run, index))}
          >
            <SquareTerminal />
            接管终端
          </Button>
        )}
        {retryable && (
          <Button size="xs" variant="outline" disabled={op.busy} onClick={() => set(true)}>
            <RotateCcw />
            {w.status === 'paused' ? '解除暂停并重试' : '重试此任务'}
          </Button>
        )}
      </div>
      {children.map((child) => (
        <Button
          size="xs"
          variant="outline"
          key={child.id}
          onClick={() => settings?.open(child.id)}
          className="min-w-0 justify-start"
        >
          <CornerDownRight />
          <span className="truncate">{child.goal}</span> · {workerStatuses[child.status] ?? child.status}
        </Button>
      ))}
      {w.status === 'interacting' && <WorkerTerminalPrompt run={run} index={index} />}
      {w.resourceState === 'release_unknown' && (
        <p role="alert" className="text-amber-700 dark:text-amber-400">
          终端状态待核实，已暂停自动关闭和重试。
        </p>
      )}
      {task.dependsOn?.length > 0 && <p>依赖 · {task.dependsOn.map((n) => '任务 ' + (n + 1)).join('、')}</p>}
      {w.note && <p className="text-foreground wrap-anywhere">{w.note}</p>}
      {w.setup && (
        <details>
          <summary className="cursor-pointer">工作树初始化 · 退出码 {w.setup.exitCode}</summary>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap select-text">
            {w.setup.stdout}
            {w.setup.stderr}
          </pre>
        </details>
      )}
      {attempts.length > 0 && (
        <details>
          <summary className="cursor-pointer">派发历史 · {attempts.length}</summary>
          <div className="mt-2 space-y-2 select-text">
            {attempts.map((d) => (
              <div key={d.id} className="bg-muted/40 rounded-md p-2 wrap-anywhere">
                <code>{d.id}</code> · {workerStatuses[d.status] ?? d.status}
                <p>{d.error || d.result}</p>
                {d.terminalOutput && (
                  <details>
                    <summary className="cursor-pointer">终端输出</summary>
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{d.terminalOutput}</pre>
                  </details>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      {!w.completedAt && w.dispatchId && <Intervention run={run} to={'dispatch:' + w.dispatchId} refresh={refresh} />}
      {!run.legacy &&
        w.status === 'queued' &&
        !w.dispatchId &&
        !run.gates?.some((g) => g.taskId === w.taskId && !g.resolvedAt) &&
        !!run.tasks?.[index] && <ChangeTask run={run} index={index} refresh={refresh} />}
      {op.error && (
        <p role="alert" className="text-destructive">
          {op.error}
        </p>
      )}
      {confirm && (
        <Decision
          destructive={false}
          title="重试这个任务？"
          confirm="确认重试"
          onCancel={() => set(false)}
          busy={op.busy}
          onConfirm={retry}
        >
          将保留派发历史，在原工作区重新执行。请先核对已有修改，确认上次进程已停止。
        </Decision>
      )}
    </div>
  );
}
export function RunOverview({ run, refresh }: { run: OrchestrationRun; refresh: () => void }) {
  const settings = useContext(RunContext);
  return (
    <div className="grid min-w-0 gap-3">
      {run.config.parentRunId && (
        <Button variant="outline" size="xs" className="justify-self-start" onClick={() => settings?.open(run.config.parentRunId)}>
          <ArrowUpRight />
          上级编排 · {run.config.parentRunId}
        </Button>
      )}
      {run.tasks && run.tasks.length > 1 && (
        <ol aria-label="任务依赖" className="bg-muted/40 grid gap-1 rounded-lg p-3 text-xs">
          {run.tasks.map((t, i) => {
            const spec = run.config.tasks[i]!;
            return (
              <li className="flex min-w-0 items-center gap-2" key={t.id}>
                {!!spec.dependsOn?.length && (
                  <span className="text-muted-foreground flex shrink-0 items-center gap-1">
                    <CornerDownRight className="size-3" />
                    {spec.dependsOn.map((n) => n + 1).join(' + ')}
                    <ChevronRight className="size-3" />
                  </span>
                )}
                <span>{i + 1}</span>
                <AgentLabel compact value={spec.agent || '待分配'} />
                <span className="min-w-0 flex-1 truncate" ref={titleOnOverflow(spec.prompt)}>
                  {spec.title || spec.prompt}
                </span>
                <span>{workerStatuses[t.status] ?? t.status}</span>
              </li>
            );
          })}
        </ol>
      )}
      {run.gates?.map((g) => (
        <DecisionGate key={g.id} runId={run.id} gate={g} refresh={refresh} />
      ))}
      {!run.completedAt && !run.legacy && run.status !== 'summarizing' && run.workers.length < 16 && (
        <ChangeTask run={run} refresh={refresh} />
      )}
      {!run.completedAt && run.workers.some((w) => w.dispatchId && !w.completedAt) && (
        <Intervention run={run} to="@all" refresh={refresh} />
      )}
      {!!run.messages?.length && (
        <details className="min-w-0 text-xs">
          <summary className="cursor-pointer font-medium">消息记录 · {run.messages.length}</summary>
          <div className="scrollbar-sleek divide-border mt-2 max-h-60 divide-y overflow-auto">
            {run.messages.map((m) => (
              <div key={m.id} className="py-2 wrap-anywhere select-text">
                <span className="text-muted-foreground flex items-center gap-1">
                  {new Date(m.createdAt).toLocaleTimeString()} · {m.subject} <ArrowUpRight className="size-3" />
                  {m.readAt ? '已处理' : '已送达'}
                </span>
                <p className="whitespace-pre-wrap">{m.body}</p>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
