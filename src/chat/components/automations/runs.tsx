import { AppService } from '@/mygo';
import { useScopedRead } from '../../lib/use-scoped-read';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  fullTime,
  listedAt,
  matchesText,
  navigateIndex,
  queryTooLong,
  runState,
  runStats,
  shortPath,
  shortTime,
  statusLabels,
} from '@/chat/lib/automations';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import type { AutomationRun } from '@/mygo';
import { RunFilters } from './filters';
import { Band } from './listing';
import { DetailTitle, FilterSearch, gutter, NoResults, panel, rowFocus, RunStatus, StatusDot, automationHost } from './shared';

export function triggerLabel(r: AutomationRun) {
  return r.rerunOf ? '重跑' : r.trigger === 'scheduled' ? '定时' : '手动';
}
export function duration(ms: number) {
  if (ms < 1000) return Math.max(ms, 0) + ' 毫秒';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' 秒';
  return Math.floor(ms / 60000) + ' 分 ' + Math.floor((ms % 60000) / 1000) + ' 秒';
}
export type HistoryProps = { runs: AutomationRun[]; now: number; open: (r: AutomationRun) => void };
const batch = 50;
const taskColumns = 'grid-cols-[minmax(9rem,1fr)_minmax(6rem,8.5rem)_minmax(8rem,1.2fr)_minmax(4rem,5rem)] px-3';
const dashboardColumns =
  'grid-cols-[minmax(8rem,.8fr)_minmax(10rem,1.2fr)_minmax(6rem,8.5rem)_minmax(8rem,1fr)_minmax(4rem,5rem)]';
function RunTable({ runs, open, task, empty }: Pick<HistoryProps, 'runs' | 'open'> & { task?: boolean; empty?: ReactNode }) {
  const [limit, setLimit] = useState(batch);
  const [selected, select] = useState('');
  const [scrolled, setScrolled] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const columns = cn('grid min-w-full items-center gap-3', task ? taskColumns : [dashboardColumns, gutter]);
  const more = limit < runs.length;
  const loadMore = () => setLimit((count) => count + batch);
  const current = runs.find((r) => r.id === selected) ?? runs[0];
  function focusRun(next: number) {
    if (next < 0) return;
    const focus = () => {
      const row = list.current?.querySelectorAll<HTMLButtonElement>('[data-run-row]')[next];
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    if (next >= limit) {
      setLimit(next + batch);
      requestAnimationFrame(focus);
    } else focus();
  }
  useEffect(() => {
    if (!task || !current) return;
    // The history heading receives focus on entry. Navigate without tabbing into a row first.
    const keydown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey ||
        !list.current?.getClientRects().length ||
        document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]') ||
        (e.target instanceof Element &&
          e.target.closest('input,textarea,select,button,a,[contenteditable],[role="button"],[role="textbox"]'))
      )
        return;
      if (e.key === 'Enter') {
        e.preventDefault();
        open(current);
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        focusRun(navigateIndex(e.key, runs.indexOf(current), runs.length));
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', task && 'bg-muted/20 rounded-lg')}>
      <div
        ref={list}
        className="scrollbar-sleek flex min-h-0 flex-1 flex-col overflow-auto"
        onScroll={(event) => {
          const el = event.currentTarget;
          setScrolled(el.scrollTop > 0);
          if (more && el.scrollHeight - el.scrollTop - el.clientHeight < 200) loadMore();
        }}
        onKeyDown={(e) => {
          if (
            e.nativeEvent.isComposing ||
            e.ctrlKey ||
            e.altKey ||
            e.shiftKey ||
            e.metaKey ||
            !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)
          )
            return;
          const index = runs.findIndex((row) => row.id === (e.target as HTMLElement).dataset['runRow']);
          if (index < 0) return;
          e.preventDefault();
          focusRun(navigateIndex(e.key, index, runs.length));
        }}
      >
        <div className="w-fit min-w-full shrink-0">
          <div
            data-scrolled-under={scrolled || undefined}
            className={cn(
              columns,
              'text-muted-foreground sticky top-0 z-10 border-b py-2 text-[11px] font-medium',
              task
                ? 'border-border/50 bg-[color-mix(in_srgb,var(--muted)_40%,var(--background))]'
                : 'bg-background data-scrolled-under:border-border/60 border-transparent',
            )}
          >
            <span>执行</span>
            {!task && <span>自动化</span>}
            <span>结果</span>
            <span>工作区</span>
            <span className="text-right">花费</span>
          </div>
          {runs.slice(0, limit).map((run) => {
            const time = listedAt(run);
            const workspace = run.branch || shortPath(run.workspacePath || run.projectPath);
            return (
              <Button
                variant="plain"
                key={run.id}
                type="button"
                data-run-row={run.id}
                data-automation-run-id={run.id}
                aria-current={(task && current === run) || undefined}
                data-current={(task && current === run) || undefined}
                className={cn(
                  columns,
                  'hover:bg-accent hover:text-accent-foreground data-current:bg-accent w-full scroll-mt-8 border-b border-(--work-divider) py-1.5 text-left text-[13px] transition-colors focus-visible:ring-2 focus-visible:ring-inset',
                )}
                onFocus={() => select(run.id)}
                onClick={() => {
                  select(run.id);
                  open(run);
                }}
              >
                <span className="min-w-0" title={triggerLabel(run) + ' · ' + fullTime(time)}>
                  <span className="block truncate font-medium">运行 #{run.number}</span>
                  <span className="text-muted-foreground mt-0.5 block truncate text-xs tabular-nums">{shortTime(time)}</span>
                </span>
                {!task && <span className="min-w-0 truncate">{run.name}</span>}
                <span className="grid min-w-0 justify-start">
                  <RunStatus run={run} />
                  {run.status === 'skipped_precheck' && run.error && (
                    <span className="text-muted-foreground mt-0.5 truncate text-xs">{run.error}</span>
                  )}
                </span>
                <span className="truncate" title={run.workspacePath || run.projectPath || undefined}>
                  {workspace || '—'}
                </span>
                <span
                  className="text-muted-foreground text-right text-xs tabular-nums"
                  title={run.tokens ? run.tokens.toLocaleString() + ' 个令牌' : undefined}
                >
                  —
                </span>
              </Button>
            );
          })}
        </div>
        {!runs.length &&
          (empty ?? (
            <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
              <p className="text-sm font-medium">暂无运行记录</p>
              <p className="text-muted-foreground text-xs">触发自动化后，运行记录将显示在这里。</p>
            </div>
          ))}
        {more && (
          <div className="flex shrink-0 justify-center px-3 py-2">
            <Button variant="outline" size="sm" onClick={loadMore}>
              加载更多运行
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
const loadMetrics = (signal: AbortSignal) => AppService.automationMetrics.with({ signal })('');
export function RunHistory({ runs, now, tabs, open }: { tabs: ReactNode } & HistoryProps) {
  const [query, search] = useState('');
  const [filter, setFilter] = useState('all');
  const deferred = useDeferredValue(query);
  const metrics = useScopedRead(true, loadMetrics, runs.map((r) => r.id + r.status).join('/'));
  const counts = useMemo(
    () =>
      runStats(
        metrics.value?.length
          ? metrics.value.map((r) => ({ status: r.status, createdAt: r.at, scheduledFor: r.at, rerunOf: '' }))
          : runs,
        now,
      ),
    [runs, metrics.value, now],
  );
  const results = useMemo(
    () =>
      runs.filter(
        (r) =>
          (filter === 'all' || filter === runState(r)) &&
          (queryTooLong(deferred) ||
            matchesText(deferred, [
              r.name,
              r.projectPath,
              r.workspacePath,
              r.agent,
              r.model,
              r.branch,
              r.error,
              '#' + r.number,
              triggerLabel(r),
              statusLabels[r.status] ?? '',
              automationHost.name,
            ])),
      ),
    [runs, filter, deferred],
  );
  return (
    <>
      <Band
        dashboard
        tools={
          <>
            <RunFilters value={filter} change={setFilter} />
            <FilterSearch value={query} change={search} label="搜索运行记录" />
          </>
        }
      >
        {tabs}
      </Band>
      {metrics.error && (
        <p role="alert" className="text-xs">
          统计读取失败，仅显示现有明细。{metrics.error}
        </p>
      )}
      <div className={cn(gutter, 'my-2 grid shrink-0 grid-cols-2 gap-2 @min-[36rem]:grid-cols-4')}>
        {[
          ['成功 · 24 小时', counts.daySuccess],
          ['失败 · 24 小时', counts.dayFailed],
          ['成功 · 7 天', counts.weekSuccess],
          ['失败 · 7 天', counts.weekFailed],
        ].map(([label, value]) => (
          <div className={cn(panel, 'flex flex-wrap items-center justify-between gap-1 px-3 py-2')} key={label}>
            <div className="text-muted-foreground text-xs">{label}</div>
            <div className="text-base font-medium tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      <RunTable
        runs={results}
        open={open}
        empty={
          runs.length ? (
            <NoResults
              query={query}
              reset={() => {
                search('');
                setFilter('all');
              }}
            />
          ) : undefined
        }
      />
    </>
  );
}
export function TaskHistory({ name, runs, back, open }: { name: string; back: () => void } & HistoryProps) {
  return (
    <div className={cn(gutter, 'flex min-h-0 flex-1 flex-col gap-3 py-4')}>
      <div>
        <DetailTitle back={back} backLabel={name}>
          执行
        </DetailTitle>
        <p className="text-muted-foreground mt-1 text-sm">
          运行 {runs.length} 次 · 已完成 {runs.filter((r) => r.status === 'completed').length} 次
        </p>
      </div>
      <RunTable runs={runs} open={open} task />
    </div>
  );
}
export function RecentRuns({ runs, open, all }: { all: () => void } & HistoryProps) {
  return (
    <aside className={cn(panel, 'min-w-0 self-start overflow-hidden @4xl:col-start-2 @4xl:row-start-1')}>
      <h3 className="text-muted-foreground flex items-center justify-between px-3 pt-3 text-xs font-medium">
        最近运行<span className="font-normal tabular-nums">{runs.length}</span>
      </h3>
      {!runs.length ? (
        <p className="text-muted-foreground px-4 py-3 text-sm">暂无运行记录</p>
      ) : (
        <>
          <ul>
            {runs.slice(0, 5).map((run) => (
              <li key={run.id} className="px-1">
                <Button
                  variant="plain"
                  data-recent-run={run.id}
                  data-automation-run-id={run.id}
                  className={cn(
                    rowFocus,
                    'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-[13px] transition-colors',
                  )}
                  onClick={() => open(run)}
                >
                  <StatusDot run={run} />
                  <span className="min-w-0 flex-1 truncate">
                    运行 #{run.number}
                    {run.status !== 'completed' && (
                      <span className={cn('ml-1.5', runState(run) === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
                        {statusLabels[run.status] ?? run.status}
                      </span>
                    )}
                    {run.status === 'skipped_precheck' && run.error && (
                      <span className="text-muted-foreground block truncate text-xs">{run.error}</span>
                    )}
                  </span>
                  <span className="text-muted-foreground shrink-0 text-xs tabular-nums" title={fullTime(listedAt(run))}>
                    {shortTime(listedAt(run))}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          <Button
            variant="plain"
            data-automation-all-runs=""
            className={cn(
              rowFocus,
              'border-border/50 text-muted-foreground hover:text-foreground flex w-full items-center gap-1 border-t px-4 py-2 text-left text-xs',
            )}
            onClick={all}
          >
            全部 {runs.length} 次运行 <ChevronRight className="size-3.5" />
          </Button>
        </>
      )}
    </aside>
  );
}
