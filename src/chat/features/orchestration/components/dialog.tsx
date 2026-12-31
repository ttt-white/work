import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Plus, RefreshCw, Settings, Workflow, X } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { newOrchestration, workerModes, type WorkerSeed } from '@/chat/features/orchestration/lib/orchestration';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/chat/ui/dialog';
import { Input } from '@/chat/ui/input';
import { cn } from '@/lib/class-names';
import { AppService, events, type OrchestrationRequest, type OrchestrationSummary } from '@/mygo';
import { Decision, hint } from '../../automations/components/shared';
import { OrchestrationExamples } from './examples';
import { OrchestrationEditor } from './editor';
import { RunContext } from '../lib/run-context';
import { WorkerRun, WorkerStatus } from './run';

const setup = (signal: AbortSignal) => AppService.readOrchestrationSetup.with({ signal })();
const list = (signal: AbortSignal) => AppService.listOrchestrations.with({ signal })();
function RunList({
  rows,
  open,
  create,
}: {
  rows: OrchestrationSummary[];
  open: (id: string) => void;
  create: (apply?: (initial: OrchestrationRequest) => OrchestrationRequest) => void;
}) {
  const [query, search] = useState('');
  const [guide, showGuide] = useState(!rows.length);
  const filtered = rows.filter((row) => (row.goal + ' ' + row.projectPath).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-border/60 space-y-2.5 border-b px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-sm font-semibold">智能体编排</h3>
            <p className={hint}>
              在聊天中输入 <code className="select-text">/orchestration 目标</code>
              ，先确认可编辑的计划，再由多个智能体分工执行。进度和结果会回到原聊天。
            </p>
          </div>
          <Button size="sm" onClick={() => create()}>
            <Plus />
            新建编排
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="ghost-muted"
            className="-ml-1.5"
            aria-expanded={guide}
            aria-controls="orchestration-guide"
            onClick={() => showGuide(!guide)}
          >
            <ChevronRight className={cn('size-3.5', guide && 'rotate-90')} />
            用法与示例
          </Button>
          <Input
            className="ml-auto h-8 max-w-[240px] min-w-0 text-xs md:text-xs"
            aria-label="搜索编排记录"
            placeholder="搜索记录…"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              if (e.target.value.trim()) showGuide(false);
            }}
          />
        </div>
      </div>
      <div className="divide-border/70 scrollbar-sleek min-h-0 flex-1 divide-y overflow-y-auto px-5">
        <div id="orchestration-guide" hidden={!guide} className="py-4">
          <OrchestrationExamples useExample={create} />
        </div>
        <div className="space-y-1 py-3">
          <h3 className="text-sm font-semibold">运行记录</h3>
          <p className={hint}>查看任务依赖、命令行操作、工作者输出和最终报告。可答复提问、处理审批，核实失败原因后重试。</p>
        </div>
        {!filtered.length && (
          <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
            <Workflow className="text-muted-foreground size-6" />
            <p className="text-sm font-medium">{!rows.length ? '还没有编排记录' : '没有匹配的记录'}</p>
            <p className={hint}>
              {!rows.length ? '新建编排，或在聊天中输入 /orchestration 来移交任务、分阶段或并行安排工作。' : '尝试其他关键词。'}
            </p>
          </div>
        )}
        {filtered.map((row) => (
          <Button
            variant="plain"
            type="button"
            key={row.id}
            data-orchestration-row={row.id}
            className="hover:bg-accent/60 flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-3 text-left"
            onClick={() => open(row.id)}
          >
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="truncate text-sm font-medium">{row.goal}</span>
              <span className="text-muted-foreground truncate text-xs">
                {new Date(row.createdAt).toLocaleString('zh-CN')} · {workerModes[row.mode as keyof typeof workerModes]} ·{' '}
                {row.finished}/{row.workerCount} 已结束{row.open ? ' · ' + row.open + ' 个打开' : ''}
              </span>
            </span>
            <WorkerStatus status={row.waiting ? 'waiting' : row.status} />
            <ChevronRight className="text-muted-foreground size-4" />
          </Button>
        ))}
      </div>
    </div>
  );
}
export default function OrchestrationDialog({ catalog, seed }: { catalog: WorktreeCatalog; seed: WorkerSeed }) {
  const { actions } = useShell();
  const [version, bump] = useState(0),
    [tick, poll] = useState(0);
  const [selected, select] = useState(seed.runId ?? '');
  const fresh = () => newOrchestration(seed, catalog.byPath.get(seed.path)?.repository.path ?? seed.path);
  const [draft, setDraft] = useState<OrchestrationRequest | null>(() => seed.initial ?? (seed.create ? fresh() : null));
  const [busy, setBusy] = useState(false),
    [confirm, ask] = useState<'back' | 'close' | null>(null);
  const dirty = useRef(false),
    started = useRef(false),
    refreshed = useRef('');
  const refresh = useCallback(() => bump((v) => v + 1), []);
  const load = useCallback((signal: AbortSignal) => AppService.readOrchestration.with({ signal })(selected), [selected]);
  const settings = useScopedRead(isMyGo(), setup, version, 'orchestration-setup');
  const history = useScopedRead(isMyGo() && !selected && !draft, list, version, 'orchestration-history');
  const detail = useScopedRead(isMyGo() && !!selected && !draft, load, version + ':' + tick, 'orchestration-run-' + selected);
  const [lastRun, retainRun] = useState(detail.value);
  if (detail.value && detail.value !== lastRun) retainRun(detail.value);
  const run = detail.value ?? (lastRun?.id === selected ? lastRun : undefined);
  const error = !isMyGo() ? '请在桌面应用中使用编排。' : draft ? settings.error : selected ? detail.error : history.error;
  useEffect(() => {
    if (!isMyGo()) return;
    const unsubscribe = events.orchestrationChanged.on(refresh);
    window.addEventListener('focus', refresh);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);
  useEffect(() => {
    if (
      draft ||
      !run ||
      run.completedAt ||
      detail.loading ||
      (run.manual && !run.workers.some((w) => w.dispatchId && !w.completedAt))
    )
      return;
    const id = setTimeout(() => poll((n) => n + 1), 450);
    return () => clearTimeout(id);
  }, [detail.loading, draft, run]);
  useEffect(() => {
    if (run?.config.mode === 'worktrees' && run.completedAt && refreshed.current !== run.id) {
      refreshed.current = run.id;
      catalog.refresh();
    }
  }, [catalog, run]);
  const edit = (next: OrchestrationRequest) => {
    dirty.current = false;
    setDraft(next);
  };
  const navigate = (destination: 'back' | 'close', force = false) => {
    if (busy) return;
    if (draft && dirty.current && !force) {
      ask(destination);
      return;
    }
    ask(null);
    dirty.current = false;
    if (destination === 'close') actions.closeOrchestration(started.current);
    else if (draft) setDraft(null);
    else select('');
  };
  const title = draft
    ? draft.followUp
      ? '继续工作'
      : draft.parentRunId
        ? '分派子任务'
        : '新建编排'
    : selected
      ? '编排详情'
      : '编排';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) navigate('close');
      }}
    >
      <DialogContent
        data-orchestration-dialog=""
        className="@container/workers h-[min(760px,90dvh)] max-w-[920px] gap-0 overflow-hidden p-0"
        showClose={false}
        onEscapeKeyDown={(e) => {
          if (busy || confirm) e.preventDefault();
        }}
      >
        <header className="border-border flex h-14 shrink-0 items-center gap-2 border-b px-4">
          {draft || selected ? (
            <Button size="icon-sm" variant="ghost-muted" aria-label="返回" disabled={busy} onClick={() => navigate('back')}>
              <ArrowLeft />
            </Button>
          ) : (
            <Workflow className="size-4" />
          )}
          <DialogTitle className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</DialogTitle>
          <DialogDescription className="sr-only">管理本机工作者、交接任务并查看运行结果</DialogDescription>
          {!draft && (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label="编排设置"
              onClick={() => {
                navigate('close');
                actions.openSettings('orchestration');
              }}
            >
              <Settings />
            </Button>
          )}
          {!draft && (
            <Button size="icon-sm" variant="ghost-muted" aria-label="刷新编排" onClick={refresh}>
              <RefreshCw className={cn((history.loading || detail.loading) && 'animate-spin')} />
            </Button>
          )}
          <Button size="icon-sm" variant="ghost-muted" aria-label="关闭编排" disabled={busy} onClick={() => navigate('close')}>
            <X />
          </Button>
        </header>
        {error && (
          <div role="alert" className="border-border text-destructive flex items-center gap-2 border-b px-5 py-2 text-xs">
            {error}
            <Button variant="outline" size="xs" onClick={refresh}>
              重试
            </Button>
          </div>
        )}
        {draft ? (
          <OrchestrationEditor
            autoPlan={
              seed.autoPlan !== false &&
              !seed.initial &&
              !!seed.goal.trim() &&
              seed.create &&
              !draft.parentRunId &&
              draft.goal === seed.goal
            }
            key={draft.requestId}
            initial={draft}
            catalog={catalog}
            originPath={seed.path}
            approval={!!settings.value?.preferences.coordinatorApprovalsEnabled}
            setBusy={setBusy}
            changed={() => {
              dirty.current = true;
            }}
            started={(r) => {
              started.current = true;
              if (r.config.sourceTab && r.config.autonomous && !r.config.parentRunId && !r.completedAt) {
                actions.addressCoordinator(r.config.sourceTab, r.id);
              }
              actions.publishWorkerReport(r);
              dirty.current = false;
              select(r.id);
              setDraft(null);
              refresh();
              if (seed.create) actions.closeOrchestration(true);
            }}
          />
        ) : selected ? (
          run ? (
            <RunContext.Provider
              value={{ catalog, approval: !!settings.value?.preferences.coordinatorApprovalsEnabled, open: select }}
            >
              <WorkerRun
                key={selected}
                run={run}
                initialTask={selected === seed.runId ? seed.taskId : undefined}
                refresh={refresh}
                done={() => {
                  select('');
                  refresh();
                }}
                edit={edit}
              />
            </RunContext.Provider>
          ) : (
            !error && <p className="text-muted-foreground m-auto text-sm">正在读取编排…</p>
          )
        ) : (
          history.value && (
            <RunList rows={history.value} open={select} create={(apply) => edit(apply ? apply(fresh()) : fresh())} />
          )
        )}
        {confirm && (
          <Decision
            title="放弃未保存的更改？"
            confirm="放弃更改"
            onCancel={() => ask(null)}
            onConfirm={() => navigate(confirm, true)}
          >
            关闭后将丢失本次任务配置，已经运行的工作者不受影响。
          </Decision>
        )}
      </DialogContent>
    </Dialog>
  );
}
