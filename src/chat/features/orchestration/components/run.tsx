import { Tabs, TabsList, TabsTrigger } from '@/chat/ui/tabs';
import { retryableLazy } from '../../../shared/components/retryable-lazy';
import { AttemptControls, RunOverview } from './controls';
import { CommandLog } from './command-log';
import { RunFiles } from '@/chat/features/files/lib/conversation-files';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  CircleCheck,
  CircleHelp,
  Copy,
  GitFork,
  LoaderCircle,
  MessageSquare,
  Pin,
  RotateCcw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { nextWorkerRun, replanOrchestration, orchestrationReport, workerStatuses } from '@/chat/features/orchestration/lib/orchestration';
import { useOperation } from '@/chat/shared/lib/use-operation';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/chat/ui/collapsible';
import { Textarea } from '@/chat/ui/textarea';
import { cn } from '@/lib/class-names';
import { AppService, type OrchestrationRun, type OrchestrationRequest, type WorkerExchange } from '@/mygo';
import { AgentLabel, Decision, hint } from '../../automations/components/shared';
import { ChatMarkdown } from '../../markdown/components/markdown';

const Acceptance = retryableLazy('验收', () => import('./acceptance'));

export function WorkerStatus({ status }: { status: string }) {
  const running = ['starting', 'running', 'summarizing'].includes(status);
  return (
    <span
      className={cn(
        'text-muted-foreground inline-flex items-center gap-1.5 text-xs',
        status === 'completed' && 'text-emerald-700 dark:text-emerald-400',
        status === 'failed' && 'text-destructive',
        status === 'waiting' && 'text-amber-700 dark:text-amber-400',
      )}
    >
      {running ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : status === 'completed' ? (
        <CircleCheck className="size-3.5" />
      ) : status === 'waiting' ? (
        <CircleHelp className="size-3.5" />
      ) : null}
      {workerStatuses[status] ?? status}
    </span>
  );
}
export function Exchange({
  entry,
  send,
  waiting,
  busy,
}: {
  entry: WorkerExchange;
  waiting: boolean;
  busy: boolean;
  send: (decision: string, answer: string) => void;
}) {
  const [answer, edit] = useState('');
  const pending = waiting && !entry.answeredAt;
  return (
    <div className={cn('space-y-2 rounded-lg border border-transparent bg-(--work-field) p-3', pending && 'border-amber-500/40')}>
      <p className="text-muted-foreground text-xs font-medium">
        {entry.kind === 'tool' ? '智能体请求批准操作' : entry.kind === 'edit' ? '文件编辑权限' : '工作者提问'}
      </p>
      <p
        className={cn(
          'text-sm wrap-anywhere whitespace-pre-wrap select-text',
          entry.kind === 'tool' && 'bg-background max-h-40 overflow-auto rounded-md p-2 font-mono text-xs',
        )}
      >
        {entry.question}
      </p>
      {pending ? (
        <>
          <Textarea
            value={answer}
            rows={2}
            maxLength={4000}
            placeholder={entry.kind !== 'ask' ? '补充理由（可选）' : '输入答复…'}
            aria-label="答复工作者"
            onChange={(e) => edit(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            {entry.kind !== 'ask' ? (
              <>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => send('deny', answer)}>
                  拒绝
                </Button>
                <Button size="sm" disabled={busy} onClick={() => send('allow', answer)}>
                  {entry.kind === 'tool' ? '批准本次请求' : '允许编辑'}
                </Button>
              </>
            ) : (
              <Button size="sm" disabled={busy || !answer.trim()} onClick={() => send('reply', answer)}>
                发送答复
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className={hint + ' wrap-anywhere whitespace-pre-wrap select-text'}>
          {entry.answeredAt ? (entry.by === 'coordinator' ? '协调者' : '你') + '：' + entry.answer : '请求已结束'}
        </p>
      )}
    </div>
  );
}
export function WorkerRun({
  run,
  initialTask,
  refresh,
  done,
  edit,
}: {
  run: OrchestrationRun;
  initialTask?: string | undefined;
  refresh: () => void;
  done: () => void;
  edit: (draft: OrchestrationRequest) => void;
}) {
  const { shell, actions } = useShell();
  const op = useOperation(refresh);
  const [page, setPage] = useState(
    !run.legacy && shell.orchestration?.acceptance && shell.orchestration.runId === run.id ? 'acceptance' : 'run',
  );
  const [deleting, confirmDelete] = useState(false);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!initialTask) return;
    const id = requestAnimationFrame(() => target.current?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(id);
  }, [initialTask]);
  const report = () => orchestrationReport(run);
  const copy = (text: string) =>
    void op.run(async () => {
      await navigator.clipboard.writeText(text);
      actions.notifyToast('已复制结果');
    });
  const cancel = (worker = '') => void op.run(() => AppService.cancelOrchestration(run.id, worker));
  const finished = !!run.completedAt || (!!run.manual && run.workers.every((w) => !w.dispatchId || w.completedAt));
  return (
    <div data-worker-run={run.id} className="flex min-h-0 flex-1 flex-col">
      {!run.legacy && (
        <Tabs value={page} onValueChange={setPage} className="px-4 pt-3">
          <TabsList aria-label="编排详情">
            <TabsTrigger value="run">执行过程</TabsTrigger>
            <TabsTrigger value="acceptance">验收</TabsTrigger>
          </TabsList>
        </Tabs>
      )}
      {page === 'acceptance' && (
        <Acceptance run={run} initialTask={initialTask} edit={edit} loadingFallback={<p className={hint}>正在加载验收…</p>} />
      )}
      <div hidden={page !== 'run'} className="scrollbar-sleek min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <header className="space-y-2">
          <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
            <WorkerStatus status={run.status} />
            <span>第 {run.depth} 层</span>
            <time>{new Date(run.createdAt).toLocaleString('zh-CN')}</time>
          </div>
          <h3 className="text-base font-semibold wrap-anywhere whitespace-pre-wrap select-text">{run.config.goal}</h3>
        </header>
        {run.error && (
          <p role="alert" className="text-destructive text-sm">
            {run.error}
          </p>
        )}
        {run.warning && <p className={hint}>{run.warning}</p>}
        <RunOverview run={run} refresh={refresh} />
        <CommandLog run={run} />
        {run.summary && (
          <div className="space-y-2 rounded-lg bg-(--work-field) p-3">
            <p className="text-sm font-medium">协调者汇总</p>
            <RunFiles value={{ kind: 'orchestration', runId: run.id, repository: run.config.projectPath, blocked: deleting }}>
              <ChatMarkdown content={run.summary} streaming={!finished} workspacePath={run.config.workspacePath} />
            </RunFiles>
          </div>
        )}
        {run.workers.map((w, i) => {
          const task = run.config.tasks[i]!;
          const selected = !!initialTask && initialTask === w.taskId;
          const live = !w.completedAt;
          const disposition = (action: string) => void op.run(() => AppService.setWorkerDisposition(run.id, w.id, action));
          return (
            <Collapsible
              key={w.id + ':' + w.closedAt}
              ref={selected ? target : undefined}
              defaultOpen={selected || !w.closedAt}
              className={cn('min-w-0 rounded-lg bg-(--work-field)', selected && 'ring-primary/35 scroll-mt-4 ring-2')}
            >
              <CollapsibleTrigger variant="summary" className="px-3 py-3">
                <span className="text-foreground flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
                  <ChevronDown className="size-3.5 shrink-0 transition-transform group-data-[state=closed]:-rotate-90" />
                  工作者 {i + 1}
                  <AgentLabel value={task.agent || '待分配'} />
                  {w.closedAt > 0 && <span className="text-muted-foreground text-xs">已关闭</span>}
                </span>
                {w.verification && (
                  <span className="text-muted-foreground text-xs">
                    验收：
                    {(
                      {
                        pending: '等待检查',
                        running: '检查中',
                        waiting_human: '等待人工验收',
                        passed: '通过',
                        failed: '失败',
                        interrupted: '中断',
                        stale: '交付已变化',
                      } as Record<string, string>
                    )[w.verification.status] ?? w.verification.status}
                  </span>
                )}
                <WorkerStatus status={run.tasks?.[i]?.held && w.status === 'queued' ? 'paused' : w.status} />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 px-3 pb-3">
                <div className="text-muted-foreground text-xs break-all select-text">
                  {task.model}
                  {w.branch ? ' · ' + w.branch : ''}
                  {w.workspacePath ? ' · ' + w.workspacePath : ''}
                </div>
                <p className="text-sm font-medium wrap-anywhere whitespace-pre-wrap select-text">{task.prompt}</p>
                <AttemptControls run={run} index={i} refresh={refresh} />
                {(w.exchanges ?? []).map((item) => (
                  <Exchange
                    key={item.id}
                    entry={item}
                    waiting={w.status === 'waiting'}
                    busy={op.busy}
                    send={(decision, answer) =>
                      void op.run(() => AppService.answerWorker(run.id, w.id, item.id, decision, answer))
                    }
                  />
                ))}
                {w.output && w.status !== 'waiting' && (
                  <div className="min-w-0 overflow-x-auto select-text">
                    <RunFiles
                      value={{
                        kind: 'orchestration',
                        runId: run.id,
                        repository: task.projectPath || run.config.projectPath,
                        worktreeId: w.worktreeId,
                        branch: w.branch,
                        blocked: deleting,
                      }}
                    >
                      <ChatMarkdown content={w.output} streaming={live} workspacePath={w.workspacePath} />
                    </RunFiles>
                  </div>
                )}
                {w.truncated && <p className={hint}>输出过长，当前显示前 256 KiB。</p>}
                {w.error && <p className="text-destructive text-xs">{w.error}</p>}
                {w.warning && <p className={hint}>{w.warning}</p>}
                <div className="border-border/60 text-muted-foreground flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs">
                  {w.releaseAt > 0 && !w.keepOpen && (
                    <span className="mr-auto">将在 {new Date(w.releaseAt).toLocaleTimeString('zh-CN')} 自动关闭</span>
                  )}
                  {w.status === 'completed' &&
                    !run.legacy &&
                    !w.takenOver &&
                    !w.attached &&
                    !['transferred', 'release_unknown', 'release_pending'].includes(w.resourceState ?? '') && (
                      <Button variant="outline" size="xs" disabled={op.busy} onClick={() => edit(nextWorkerRun(run, i, true))}>
                        <MessageSquare />
                        继续工作
                      </Button>
                    )}
                  {!run.legacy && (w.status === 'waiting' || w.status === 'completed') && (
                    <Button variant="outline" size="xs" disabled={op.busy} onClick={() => edit(nextWorkerRun(run, i, false))}>
                      <GitFork />
                      分派子任务
                    </Button>
                  )}
                  {!live && w.workspacePath && (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      onClick={() => void op.run(() => actions.openWorkerChat(run, i))}
                      disabled={op.busy}
                    >
                      <ArrowUpRight />
                      打开聊天
                    </Button>
                  )}
                  {!w.takenOver &&
                    !w.attached &&
                    w.stopReason !== 'abandoned' &&
                    w.resourceState !== 'release_unknown' &&
                    w.resourceState !== 'release_pending' &&
                    !w.closedAt &&
                    !run.legacy &&
                    !!w.dispatchId && (
                      <Button
                        variant={w.keepOpen ? 'secondary' : 'ghost-muted'}
                        size="xs"
                        aria-pressed={w.keepOpen}
                        onClick={() => disposition(w.keepOpen ? 'auto' : 'keep')}
                        disabled={op.busy}
                      >
                        <Pin />
                        {w.keepOpen ? '取消保持打开' : '保持打开'}
                      </Button>
                    )}
                  {run.legacy ? null : live ? (
                    <Button variant="ghost-muted" size="xs" onClick={() => cancel(w.id)} disabled={op.busy}>
                      <Square />
                      取消工作者
                    </Button>
                  ) : (
                    !w.takenOver &&
                    w.stopReason !== 'abandoned' &&
                    w.closedAt === 0 && (
                      <Button variant="ghost-muted" size="xs" onClick={() => disposition('close')} disabled={op.busy}>
                        <X />
                        关闭工作者
                      </Button>
                    )
                  )}
                  {w.output && w.status !== 'waiting' && (
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      onClick={() => copy(w.output)}
                      aria-label={'复制工作者 ' + (i + 1) + ' 的结果'}
                    >
                      <Copy />
                    </Button>
                  )}
                </div>
              </CollapsibleContent>
            </Collapsible>
          );
        })}
      </div>
      <div hidden={page !== 'run'} className="border-border flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-3">
        {op.error && (
          <p role="alert" className="text-destructive w-full text-xs">
            {op.error}
          </p>
        )}
        {finished ? (
          <>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label="删除编排记录"
              disabled={op.busy}
              onClick={() => confirmDelete(true)}
            >
              <Trash2 />
            </Button>
            {!run.legacy && !!run.workers.length && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => edit(replanOrchestration(run, shell.orchestration?.sourceTab ?? ''))}
              >
                <RotateCcw />
                重新编排
              </Button>
            )}
            <Button size="sm" className="ml-auto" variant="outline" onClick={() => copy(report())}>
              <Copy />
              复制结果
            </Button>
            {shell.orchestration?.sourceTab && shell.orchestration.sourceTab !== run.config.sourceTab && (
              <Button size="sm" onClick={() => void op.run(async () => actions.insertWorkerReport(report()))}>
                带回原聊天
              </Button>
            )}
          </>
        ) : (
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => cancel()} disabled={op.busy}>
            <Square />
            取消编排
          </Button>
        )}
      </div>
      {deleting && (
        <Decision
          title="删除编排记录？"
          confirm="删除记录"
          busy={op.busy}
          onCancel={() => confirmDelete(false)}
          onConfirm={() =>
            void op
              .run(async () => {
                await AppService.deleteOrchestration(run.id);
                done();
              })
              .then(() => confirmDelete(false))
          }
        >
          移除这次编排的所有输出和答复。工作树及其中的修改会保留。
        </Decision>
      )}
    </div>
  );
}
