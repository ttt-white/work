import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, ChevronUp, CornerDownRight, Square, Workflow } from 'lucide-react';
import { AppService, type OrchestrationRun } from '@/mygo';
import { useShell } from '@/chat/store';
import { AGENT_NAMES } from '@/chat/data';
import { workerAgents, workerOrder, workerElapsed } from '@/chat/features/orchestration/lib/orchestration';
import { useWorkerActivity, refreshWorkerFeed } from '@/chat/features/orchestration/lib/use-worker-feed';
import { useOperation } from '@/chat/shared/lib/use-operation';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { AgentLabel, Decision } from '../../automations/components/shared';
import { HoldTask } from './controls';
import { WorkerStatus } from './run';

function WorkerList({ run }: { run: OrchestrationRun }) {
  const activity = useWorkerActivity();
  const { actions } = useShell();
  const op = useOperation(refreshWorkerFeed);
  const [confirm, setConfirm] = useState('');
  const [expanded, toggle] = useState('');
  const [now, tick] = useState(Date.now);
  const waiting = run.workers.some((w) => w.startedAt && !w.completedAt);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waiting]);
  return (
    <>
      <div className="flex items-center gap-2 px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={run.config.goal}>
          {run.config.goal}
        </span>
        <Button size="xs" variant="ghost-muted" onClick={() => actions.openOrchestration(run.id)}>
          详情
          <ArrowUpRight />
        </Button>
      </div>
      <div className="scrollbar-sleek min-h-0 overflow-y-auto overscroll-contain">
        {workerOrder(run).map(({ index: i, depth }) => {
          const w = run.workers[i]!,
            t = run.config.tasks[i]!,
            task = run.tasks?.[i];
          const tool = w.dispatchId && !w.completedAt ? activity.get(w.dispatchId) : undefined;
          const elapsed = workerElapsed(w.startedAt, w.completedAt || now);
          const status =
            task?.held && w.status === 'queued'
              ? 'paused'
              : w.status === 'queued' && task?.status === 'blocked'
                ? 'blocked'
                : w.status;
          const doing = tool && status === 'running' ? [tool.label, tool.detail].filter(Boolean).join(' ') : w.note;
          const agent = workerAgents.find((a) => a === t.agent);
          const name = agent ? AGENT_NAMES[agent] : t.agent;
          const deps = t.dependsOn?.map((d) => '#' + (d + 1)).join('、');
          const description = [name, t.title || t.prompt, doing, w.error, elapsed].filter(Boolean).join(' · ');
          const open = expanded === w.id;
          return (
            <div
              key={w.id}
              data-worker-dock-row={w.id}
              className="group hover:bg-accent/50 focus-within:bg-accent/50 rounded-md text-xs"
              style={{ paddingInlineStart: Math.min(depth, 4) * 12 }}
            >
              <div className="flex min-w-0 items-center gap-0.5 px-1">
                <button
                  type="button"
                  title={description}
                  aria-label={description}
                  aria-expanded={open}
                  onClick={() => toggle(open ? '' : w.id)}
                  className="focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset"
                >
                  {depth > 0 ? (
                    <CornerDownRight className="text-muted-foreground size-3 shrink-0" />
                  ) : (
                    <ChevronRight className={cn('text-muted-foreground size-3 shrink-0', open && 'rotate-90')} />
                  )}
                  <AgentLabel compact value={t.agent || '待分配'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{t.title || t.prompt}</span>
                    {(doing || w.error) && (
                      <span
                        className={cn(
                          'text-muted-foreground mt-0.5 block truncate',
                          (w.error || tool?.state === 'failed') && 'text-destructive',
                        )}
                        data-worker-activity={tool?.state}
                      >
                        {w.error || doing}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 whitespace-nowrap">
                    <WorkerStatus status={status} />
                  </span>
                  <span className="text-muted-foreground hidden w-10 shrink-0 text-right tabular-nums @min-[440px]:inline">
                    {elapsed}
                  </span>
                </button>
                <HoldTask
                  run={run}
                  index={i}
                  disabled={op.busy}
                  onChange={(hold) => void op.run(() => AppService.holdOrchestrationTask(run.id, task!.id, hold))}
                />
                {!w.completedAt && (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={'停止工作者 ' + (i + 1)}
                    disabled={op.busy}
                    onClick={() => setConfirm(w.id)}
                  >
                    <Square />
                  </Button>
                )}
              </div>
              {open && (
                <div className="text-muted-foreground grid gap-1 px-6 pt-1 pb-2 wrap-anywhere select-text">
                  <span>
                    #{i + 1} · {name} · {t.model || '默认模型'} · {t.surface === 'terminal' ? '终端' : '聊天'} {elapsed}
                  </span>
                  <span>{t.prompt}</span>
                  {deps && <span>依赖 {deps}</span>}
                  {w.workspacePath && <span>{w.workspacePath}</span>}
                  {tool && (
                    <span>
                      {tool.label} · {tool.detail} ·{' '}
                      {tool.state === 'running' ? '执行中' : tool.state === 'failed' ? '失败' : '已结束'}
                    </span>
                  )}
                  {w.warning && <span>{w.warning}</span>}
                  {w.error && <span className="text-destructive">{w.error}</span>}
                  {w.completedAt && w.output && <span className="line-clamp-3">{w.output}</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {run.warning && <p className="text-muted-foreground px-2 py-1 text-xs wrap-anywhere">{run.warning}</p>}
      {op.error && (
        <p role="alert" className="text-destructive px-2 py-1 text-xs">
          {op.error}
        </p>
      )}
      {confirm && (
        <Decision
          title="停止这个工作者？"
          confirm="停止任务"
          onCancel={() => setConfirm('')}
          busy={op.busy}
          onConfirm={() => void op.run(() => AppService.cancelOrchestration(run.id, confirm)).then(() => setConfirm(''))}
        >
          该工作者及其助手将停止，依赖这个结果的任务会跳过。已完成的文件修改会保留。
        </Decision>
      )}
    </>
  );
}

export function WorkerRoster({ run, count }: { run: OrchestrationRun; count: number }) {
  const [open, setOpen] = useState(false);
  const [hovered, hover] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const show = open || hovered;
  const finished = run.workers.filter((w) => w.completedAt).length;
  const running = run.workers.filter((w) => ['running', 'starting'].includes(w.status)).length;
  const failed = run.workers.filter((w) => ['failed', 'unconfirmed'].includes(w.status)).length;
  const paused = run.tasks?.filter((t, i) => t.held && !run.workers[i]?.completedAt).length;
  const label = count
    ? count + ' 个待处理'
    : failed
      ? failed + ' 个异常'
      : running
        ? running + ' 个运行中'
        : paused
          ? paused + ' 个已暂停'
          : finished === run.workers.length && !run.completedAt
            ? '正在汇总'
            : run.completedAt
              ? '已结束'
              : '等待中';
  const close = () => {
    setOpen(false);
    hover(false);
  };
  useEffect(() => {
    if (!show) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        !root.current?.contains(event.target) &&
        !event.target.closest('[role="dialog"],[role="alertdialog"]')
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="alertdialog"]')) {
        close();
        pill.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [show]);
  return (
    <div
      className="relative min-w-0"
      ref={root}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') hover(true);
      }}
      onPointerLeave={() => hover(false)}
    >
      {show && (
        <div
          ref={card}
          id={id}
          data-worker-dock-panel=""
          className="absolute bottom-full left-0 z-40 w-[min(31rem,calc(100cqw-2rem))] pb-1.5"
          onFocus={() => setOpen(true)}
          onPointerDown={() => setOpen(true)}
        >
          <div className="border-border bg-popover text-popover-foreground shadow-floating flex max-h-[min(45cqh,26rem)] flex-col overflow-hidden rounded-lg border p-1">
            <WorkerList run={run} />
          </div>
        </div>
      )}
      <button
        type="button"
        data-worker-dock-pill=""
        ref={pill}
        aria-label={(show ? '收起编排 ' : '展开编排 ') + run.config.goal + ' · ' + label}
        aria-expanded={show}
        aria-controls={show ? id : undefined}
        className={cn(
          'text-muted-foreground focus-visible:ring-ring flex h-7 max-w-full items-center gap-1.5 rounded-md bg-(--work-field) px-2 text-xs whitespace-nowrap outline-none hover:bg-(--work-active) focus-visible:ring-2 focus-visible:ring-inset',
          show && 'bg-accent',
        )}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            requestAnimationFrame(() => card.current?.querySelector('button')?.focus());
          }
        }}
      >
        <Workflow
          className={cn(
            'size-3.5 shrink-0',
            count ? 'text-status-warning-text' : failed ? 'text-destructive' : running ? 'text-primary' : 'text-muted-foreground',
          )}
        />
        <span className="truncate">{label}</span>
        <span className="tabular-nums">
          {finished}/{run.workers.length}
        </span>
        <ChevronUp className={cn('size-3 shrink-0 transition-transform motion-reduce:transition-none', show && 'rotate-180')} />
      </button>
    </div>
  );
}
