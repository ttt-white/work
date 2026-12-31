import { useCallback } from 'react';
import { ArrowUpRight, Check, Pencil, X } from 'lucide-react';
import { planExecutionLabel, planIssue, workerStatuses } from '@/chat/features/orchestration/lib/orchestration';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { useWorkerFeed, workerDetail } from '@/chat/features/orchestration/lib/use-worker-feed';
import { useChat, useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import type { OrchestrationRequest, OrchestrationRun } from '@/mygo';
import { AgentLabel } from '../../automations/components/shared';

function TaskTable({ config, run }: { config: OrchestrationRequest; run?: OrchestrationRun }) {
  return (
    <div className="scrollbar-sleek border-border/70 overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[340px] border-collapse text-left text-[13px] leading-relaxed">
        <thead className="bg-muted/50 text-chat-foreground-strong">
          <tr>
            {['任务', '内容', '智能体', '依赖', '状态'].map((column) => (
              <th
                key={column}
                scope="col"
                className="border-border/60 border-r px-2.5 py-1.5 font-medium whitespace-nowrap last:border-r-0"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {config.tasks.map((task, i) => {
            const worker = run?.workers[i],
              row = run?.tasks?.[i];
            const status =
              row?.held && worker?.status === 'queued'
                ? 'paused'
                : worker?.status === 'queued' && row?.status === 'blocked'
                  ? 'blocked'
                  : worker?.status;
            const depends = !run && config.mode === 'sequence' && i ? [i - 1] : (task.dependsOn ?? []);
            return (
              <tr
                key={row?.id ?? i}
                className="border-border/60 border-t align-top [&>td]:border-r [&>td]:px-2.5 [&>td]:py-2 [&>td]:last:border-r-0"
              >
                <td className="text-muted-foreground font-mono" title={row?.id}>
                  #{i + 1}
                </td>
                <td className="min-w-24 wrap-anywhere whitespace-pre-wrap">{task.prompt || config.goal}</td>
                <td className="text-xs">
                  <AgentLabel value={task.agent} />
                  <span className="text-muted-foreground block max-w-32 text-[11px] wrap-anywhere">{task.model}</span>
                </td>
                <td className="text-muted-foreground font-mono">{depends.map((n) => '#' + (n + 1)).join('、') || '—'}</td>
                <td className="text-muted-foreground text-xs whitespace-nowrap" title={worker?.error || worker?.dispatchId}>
                  {status ? (workerStatuses[status] ?? status) : '待确认'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Only the most recent proposal in this tab is actionable. Quoted text,
// replayed history and earlier answers never expose a launch button.
export function ConversationPlan({ id }: { id: string }) {
  const { state, actions } = useChat();
  const { shell } = useShell();
  const plan = state.planning;
  if (!plan || plan.draft.sourceMessage !== id || plan.draft.sourceTab !== state.tabId) return null;
  const { draft, ready, starting, branch } = plan;
  const issue = ready ? planIssue(plan, shell.catalog) : '';
  const busy = starting || state.isWorking || state.isStopping;
  return (
    <section data-work-orchestration-plan={draft.requestId} className="mt-3 min-w-0 space-y-2.5">
      {ready && (
        <>
          <div className="text-chat-foreground-strong font-semibold wrap-anywhere">{draft.goal}</div>
          <TaskTable config={draft} />
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <AgentLabel value={draft.coordinator.agent} />
            <span>
              协调 · {draft.tasks.length} 项任务 · {planExecutionLabel(draft)}
            </span>
            <span className="min-w-0 truncate" title={draft.workspacePath}>
              {branch || draft.workspacePath} · 只读{draft.mode === 'worktrees' ? ' · 独立工作树' : ''}
            </span>
          </div>
          {draft.context && (
            <details className="text-muted-foreground text-xs">
              <summary className="hover:text-foreground w-fit cursor-pointer">查看将交给工作者的聊天上下文</summary>
              <div className="scrollbar-sleek mt-1.5 max-h-36 overflow-auto wrap-anywhere whitespace-pre-wrap">
                {draft.context}
              </div>
            </details>
          )}
          {issue && (
            <p className="text-destructive text-xs" role="alert">
              {issue}
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-1.5" data-native-chat-find-skip="">
        {ready && (
          <Button size="sm" disabled={busy || !!issue || state.workspaceBusy} onClick={() => actions.decidePlan(id, 'start')}>
            <Check />
            {starting ? '正在启动…' : '确认并开始编排'}
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => actions.decidePlan(id, 'edit')}>
          <Pencil />
          {ready ? '编辑计划' : '手动制定计划'}
        </Button>
        <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => actions.decidePlan(id, 'cancel')}>
          <X />
          退出编排
        </Button>
      </div>
    </section>
  );
}

export function ConversationWorkflow({ id }: { id: string }) {
  const { state } = useChat();
  const { actions } = useShell();
  const row = useWorkerFeed().find((r) => r.id === id && r.sourceTab === state.tabId);
  const load = useCallback(async () => {
    if (!row) return;
    const run = await workerDetail(row);
    return run.id === id && run.config.sourceTab === state.tabId ? run : undefined;
  }, [row, id, state.tabId]);
  const { value: run } = useScopedRead(!!row, load, row, 'workflow-' + state.tabId + '-' + id);
  if (!run) return null;
  const started = run.workers.flatMap((w, i) =>
    w.dispatchId && w.startedAt && w.status !== 'starting' && w.status !== 'queued' ? [i] : [],
  );
  return (
    <section data-work-orchestration-workflow={run.id} className="mt-2 min-w-0 space-y-2">
      {started.map((i) => {
        const task = run.config.tasks[i]!;
        const direct = run.commandLog?.some(
          (entry) =>
            entry.role === 'coordinator' && entry.name === 'worker-start' && entry.dispatchId === run.workers[i]!.dispatchId,
        );
        return (
          <div key={run.workers[i]!.dispatchId} className="text-muted-foreground flex min-w-0 items-center gap-2 text-[13px]">
            <AgentLabel value={task.agent} compact />
            <span className="shrink-0">{direct ? '已通过命令行启动' : '已启动'}</span>
            <span className="text-chat-foreground truncate font-medium" title={task.prompt}>
              {task.title || task.prompt || run.config.goal}
            </span>
          </div>
        );
      })}
      {!run.completedAt && (
        <p className="text-muted-foreground text-[13px]">
          {row?.waiting ? '有待处理的请求，请在下方查看。' : '有进展或需要你决定时，我会回到这里。'}
        </p>
      )}
      <div className="flex items-center justify-between">
        <span className="font-medium">任务依赖（{run.config.tasks.length} 项）</span>
        <Button size="xs" variant="ghost-muted" onClick={() => actions.openOrchestration(run.id)}>
          查看详情
          <ArrowUpRight />
        </Button>
      </div>
      <TaskTable config={run.config} run={run} />
    </section>
  );
}
