import { useCallback, useState } from 'react';
import { useWorkerFeed, workerDetail, refreshWorkerFeed } from '@/chat/features/orchestration/lib/use-worker-feed';
import { ArrowUpRight, MessageSquare, X } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { useChat, useShell } from '@/chat/store';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { useOperation } from '@/chat/shared/lib/use-operation';
import { Button } from '@/chat/ui/button';
import { SelectField } from '@/chat/ui/select';
import { AppService, type OrchestrationRun } from '@/mygo';
import { WorkerTerminalPrompt } from './terminal-prompt';
import { WorkerRoster } from './roster';
import { Exchange } from './run';
import { DecisionGate } from './controls';

function DockRun({ run, refresh }: { run: OrchestrationRun; refresh: () => void }) {
  const { actions } = useShell();
  const { state } = useChat();
  const target = state.coordinatorTarget;
  const addressed = target?.id === run.id;
  const canAddress =
    run.config.autonomous &&
    !run.config.parentRunId &&
    !run.manual &&
    !run.legacy &&
    (!run.completedAt || run.status === 'completed');
  const op = useOperation(refresh);

  const pending = run.workers
    .flatMap((w, i) =>
      w.exchanges.filter((e) => w.status === 'waiting' && !e.answeredAt).map((entry) => ({ entry, worker: w, index: i })),
    )
    .sort((a, b) => a.entry.createdAt - b.entry.createdAt);
  const terminals = run.workers.filter((w) => w.status === 'interacting');
  const gates = run.gates?.filter((g) => !g.resolvedAt && !run.completedAt) ?? [];
  const count = pending.length + gates.length + terminals.length;
  return (
    <div className="min-w-0 space-y-1.5" key={run.id} data-native-chat-background-tasks={run.id}>
      <div className="flex min-w-0 items-center gap-1.5">
        <WorkerRoster run={run} count={count} />
        <Button variant="ghost-muted" size="icon-xs" aria-label="打开编排详情" onClick={() => actions.openOrchestration(run.id)}>
          <ArrowUpRight />
        </Button>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-xs" title={run.config.goal}>
          {run.config.goal}
        </span>
        {canAddress && (
          <Button
            size="xs"
            variant={addressed ? 'outline' : 'ghost-muted'}
            className="shrink-0 rounded-full text-xs"
            aria-pressed={addressed}
            tooltip={addressed ? '切回普通聊天' : '在输入框中给协调者发消息'}
            onClick={() => actions.addressCoordinator(state.tabId, addressed ? undefined : run.id, !!run.completedAt)}
          >
            <MessageSquare />
            {addressed ? '发给协调者' : run.completedAt ? '继续协调' : '联系协调者'}
            {addressed && <X />}
          </Button>
        )}
      </div>
      {!!count && (
        <div
          data-native-chat-worker-approvals=""
          className="scrollbar-sleek grid max-h-[32cqh] gap-2 overflow-y-auto overscroll-contain"
        >
          <span className="sr-only" role="status">
            {count} 个问题等待处理
          </span>
          {terminals.map((w) => (
            <WorkerTerminalPrompt key={w.id} run={run} index={run.workers.indexOf(w)} />
          ))}
          {pending.map(({ entry, worker, index }) => (
            <div key={entry.id} data-native-chat-worker-approval={entry.id}>
              <p className="text-muted-foreground mb-1 text-xs">
                工作者 {index + 1} · {run.config.tasks[index]!.agent}
              </p>
              <Exchange
                entry={entry}
                waiting
                busy={op.busy}
                send={(decision, answer) =>
                  void op.run(() => AppService.answerWorker(run.id, worker.id, entry.id, decision, answer))
                }
              />
            </div>
          ))}
          {gates.map((gate) => (
            <DecisionGate key={gate.id} gate={gate} runId={run.id} refresh={refresh} />
          ))}
          {op.error && (
            <p className="text-destructive text-xs" role="alert">
              {op.error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkerDock() {
  const { state } = useChat();
  const { actions } = useShell();
  const { tabId, coordinatorTarget } = state;
  const [selected, select] = useState('');
  const rows = useWorkerFeed();
  const mine = rows.filter((row) => row.sourceTab === tabId);
  const candidates = mine.filter(
    (row, i) => !row.completedAt || !i || row.waiting || row.id === coordinatorTarget?.id || row.id === selected,
  );
  const active =
    candidates.find((row) => row.id === coordinatorTarget?.id) ??
    candidates.find((row) => row.id === selected) ??
    candidates.find((row) => row.waiting) ??
    candidates[0];
  const refresh = refreshWorkerFeed;
  const load = useCallback(async () => {
    if (!active) return;
    const run = await workerDetail(active);
    return run.config.sourceTab === tabId && run.id === active.id ? run : undefined;
  }, [tabId, active]);
  const { value } = useScopedRead(isMyGo() && !!tabId && !!active, load, active, 'worker-dock-' + tabId + '-' + active?.id);
  const otherPending = candidates.reduce((total, r) => total + (r === active ? 0 : r.waiting), 0);
  if (!value && !coordinatorTarget) return null;
  return (
    <div
      data-native-chat-worker-dock=""
      className="relative mx-auto w-full max-w-[calc(var(--chat-content-max-width)+var(--spacing)*6)] shrink-0 space-y-1.5 px-3 pt-2 sm:max-w-[calc(var(--chat-content-max-width)+var(--spacing)*8)] sm:px-4"
    >
      {candidates.length > 1 && active && (
        <div className="flex min-w-0 items-center gap-1.5">
          <SelectField
            size="sm"
            label="切换当前聊天的编排"
            className="h-6 min-w-0 flex-1 text-xs"
            options={candidates.map((row, i) => ({
              value: row.id,
              label: i + 1 + '. ' + (row.waiting ? row.waiting + ' 个待处理 · ' : '') + row.goal,
            }))}
            value={active.id}
            change={(id) => {
              // Selecting a different run must never silently redirect a draft.
              if (coordinatorTarget) actions.addressCoordinator(tabId);
              select(id);
            }}
          />
          {!!otherPending && (
            <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">另有 {otherPending} 个待处理</span>
          )}
        </div>
      )}
      {coordinatorTarget && value?.id !== coordinatorTarget.id && (
        <Button size="xs" variant="outline" onClick={() => actions.addressCoordinator(tabId)}>
          发给协调者
          <X />
        </Button>
      )}
      {value && <DockRun key={value.id} run={value} refresh={refresh} />}
    </div>
  );
}
