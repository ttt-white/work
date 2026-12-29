import { isRemote } from '@/chat/lib/remote-window';
import { useDeferredValue, useMemo, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Ellipsis, Plus } from 'lucide-react';
import { FilterPills, TaskFilters } from './filters';
import {
  allTasks,
  automationGroups,
  fullTime,
  groupLabels,
  listedAt,
  navigateIndex,
  nextRunTime,
  relativeTime,
  runState,
  scheduleLabel,
  shortPath,
  statusLabels,
  type AutomationTemplate,
  type TaskGroup,
  type TaskSort,
} from '@/chat/lib/automations';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import type { Automation, AutomationRun } from '@/mygo';
import { readPlan } from '@/chat/lib/automation-build';
import { AgentLabel, automationHost, FilterSearch, gutter, TemplateCards } from './shared';

const grid = cn(
  gutter,
  'grid grid-cols-[minmax(14rem,1fr)_minmax(6rem,9rem)_minmax(7.5rem,10rem)_minmax(7.5rem,10rem)_2.5rem] items-center gap-3',
);
const frozen =
  'sticky left-(--rail-page-gutter) z-10 flex min-w-0 self-stretch items-center bg-inherit before:absolute before:inset-y-0 before:-left-(--rail-page-gutter) before:w-(--rail-page-gutter) before:bg-inherit after:absolute after:inset-y-0 after:-right-3 after:w-3 after:bg-inherit';
const groupsOrder = Object.keys(groupLabels) as TaskGroup[];

export function Band({ children, tools, dashboard = false }: { children: ReactNode; tools?: ReactNode; dashboard?: boolean }) {
  return (
    <div
      data-rail-page-toolbar=""
      className={cn(gutter, 'relative flex h-10 shrink-0 items-stretch justify-between gap-3', !dashboard && 'mb-2')}
    >
      <nav
        aria-label="自动化"
        data-rail-page-views=""
        className="flex min-w-0 flex-1 scrollbar-none items-stretch gap-4 overflow-x-auto"
      >
        {children}
      </nav>
      {tools && <div className="flex shrink-0 items-center gap-1.5">{tools}</div>}
    </div>
  );
}
export function Tab({ children, selected, select }: { children: ReactNode; selected: boolean; select: () => void }) {
  return (
    <Button
      variant="plain"
      aria-current={selected ? 'page' : undefined}
      onClick={select}
      className="text-muted-foreground hover:text-foreground aria-[current=page]:text-foreground aria-[current=page]:after:bg-foreground relative h-full shrink-0 text-xs font-medium after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-t-sm focus-visible:ring-inset"
    >
      {children}
    </Button>
  );
}
function LastRun({ task, run, now }: { task: Automation; run: AutomationRun | undefined; now: number }) {
  const time = run ? listedAt(run) : task.lastRunAt;
  const status = run && (statusLabels[run.status] || run.status);
  const failed = run && runState(run) === 'failed';
  return (
    <span
      className={cn('inline-flex min-w-0 items-center gap-1.5 truncate', failed ? 'text-destructive' : 'text-muted-foreground')}
      title={[time ? fullTime(time) : '', run?.error].filter(Boolean).join(' · ') || undefined}
    >
      {!!time && (
        <span
          className={cn('size-1.5 shrink-0 rounded-full', failed ? 'bg-destructive' : 'bg-muted-foreground/70')}
          aria-hidden="true"
        />
      )}
      <span className="truncate">{[status, relativeTime(time, now)].filter(Boolean).join(' ')}</span>
    </span>
  );
}
export function TaskList({
  items,
  selection,
  select,
  runs,
  unavailable,
  now,
  tabs,
  create,
  open,
  menu,
}: {
  items: Automation[];
  selection: string;
  select: (id: string) => void;
  runs: AutomationRun[];
  unavailable: ReadonlySet<string>;
  now: number;
  tabs: ReactNode;
  create: (t?: AutomationTemplate) => void;
  open: (t: Automation) => void;
  menu: (t: Automation, el: HTMLElement, x?: number, y?: number) => void;
}) {
  const [query, search] = useState(''),
    [filter, change] = useState(allTasks),
    [sort, setSort] = useState<TaskSort>(null);
  const [scrolled, setScrolled] = useState(false);
  const deferred = useDeferredValue(query);
  const list = useRef<HTMLDivElement>(null);
  const { groups, last } = useMemo(
    () => automationGroups(items, runs, deferred, filter, sort, unavailable, automationHost),
    [items, runs, deferred, filter, sort, unavailable],
  );
  const visible = useMemo(() => groupsOrder.flatMap((key) => groups[key]), [groups]);
  const selectedIndex = visible.findIndex((item) => item.id === (selection || items[0]?.id));
  const current = selectedIndex < 0 && deferred.trim() ? 0 : selectedIndex;
  const previousRows = useRef(visible);
  const focused = useRef('');
  useLayoutEffect(() => {
    const previous = previousRows.current;
    previousRows.current = visible;
    const container = list.current;
    if (!container?.getClientRects().length) return;
    const lostIndex = previous.findIndex((item) => item.id === focused.current);
    if (lostIndex >= 0 && document.activeElement === document.body && !visible.some((item) => item.id === focused.current)) {
      const remaining = new Set(visible.map((item) => item.id));
      const next =
        previous.slice(lostIndex + 1).find((item) => remaining.has(item.id)) ??
        previous
          .slice(0, lostIndex)
          .reverse()
          .find((item) => remaining.has(item.id));
      const row = next && container.querySelector<HTMLElement>('[data-automation-row="' + CSS.escape(next.id) + '"]');
      focused.current = '';
      (row ?? container.parentElement?.querySelector<HTMLElement>('[data-rail-page-toolbar] [aria-haspopup="menu"]'))?.focus();
    } else if (selectedIndex < 0 && current === 0 && visible[0]) {
      select(visible[0].id);
    }
  }, [current, select, selectedIndex, visible]);
  const sortButton = (key: 'name' | 'lastRun', label: string) => {
    const active = sort?.field === key;
    return (
      <Button
        variant="plain"
        className={cn(
          'hover:text-foreground flex max-w-full min-w-0 items-center gap-1 rounded-sm text-left text-[11px] font-medium select-none',
          active && 'text-foreground',
        )}
        aria-label={active ? label + (sort.asc ? '，升序' : '，降序') : label}
        onClick={() => setSort({ field: key, asc: active ? !sort.asc : key === 'name' })}
      >
        <span className="truncate">{label}</span>
        {active && (sort.asc ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </Button>
    );
  };
  const navigate = (key: string, focusRow = false) => {
    const index = key === 'Enter' ? Math.max(0, current) : navigateIndex(key, current, visible.length);
    const task = visible[index];
    if (!task) return;
    if (key === 'Enter') {
      select(task.id);
      open(task);
      return;
    }
    select(task.id);
    const row = list.current?.querySelectorAll<HTMLElement>('[data-automation-row]')[index];
    if (focusRow) row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey ||
      event.ctrlKey ||
      !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
    )
      return;
    event.preventDefault();
    navigate(event.key, true);
  }
  return (
    <>
      <Band
        tools={
          <>
            <TaskFilters value={filter} change={change} />
            <FilterSearch value={query} change={search} label="搜索自动化" navigate={navigate} />
          </>
        }
      >
        {tabs}
      </Band>
      <FilterPills value={filter} change={change} />
      <div
        className="scrollbar-sleek min-h-0 flex-1 overflow-auto"
        ref={list}
        onKeyDown={keyDown}
        onBlur={(e) => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) focused.current = '';
        }}
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
      >
        {!items.length ? (
          <>
            <p data-empty-state="all-hosts-empty" className="text-muted-foreground px-6 py-6 text-center text-[13px]">
              {isRemote ? automationHost.name + ' 上没有自动化' : '已加载的主机上没有自动化'}
            </p>
            {!isRemote && (
              <div className="mx-auto grid max-w-2xl gap-2 px-4 pb-4 @min-[36rem]:grid-cols-2">
                <h2 className="col-span-full px-1 pb-1 text-sm font-medium">从模板开始</h2>
                <TemplateCards choose={create} />
                <Button variant="outline" className="col-span-full mt-1 w-full text-[13px]" onClick={() => create()}>
                  <Plus className="size-4" />
                  添加新任务
                </Button>
              </div>
            )}
          </>
        ) : !visible.length ? (
          <p role="status" data-empty-state="search-no-match" className="text-muted-foreground px-6 py-6 text-center text-[13px]">
            {query.trim() ? '没有与搜索匹配的自动化' : '没有与筛选条件匹配的自动化'}
          </p>
        ) : (
          <div className="w-fit min-w-full">
            <div
              data-scrolled-under={scrolled ? '' : undefined}
              className={cn(
                grid,
                'bg-background text-muted-foreground data-scrolled-under:border-border/50 sticky top-0 z-30 h-8 border-b border-transparent text-[11px] font-medium',
              )}
            >
              <span className={frozen}>{sortButton('name', '名称')}</span>
              <span>项目</span>
              <span>下次运行</span>
              <span>{sortButton('lastRun', '最后一次运行')}</span>
              {!isRemote && <span className="sr-only">操作</span>}
            </div>
            {groupsOrder.map((key) => {
              const tasks = groups[key];
              if (!tasks.length) return null;
              return (
                <section
                  key={key}
                  role="group"
                  aria-label={groupLabels[key]}
                  className="border-border/50 not-first-of-type:border-t"
                >
                  <div className={cn(gutter, 'text-muted-foreground sticky left-0 w-fit pt-3 pb-1 text-xs font-semibold')}>
                    {groupLabels[key]}
                    <span className="ml-1.5 font-normal tabular-nums">· {tasks.length}</span>
                  </div>
                  <div className="divide-y divide-(--work-divider)">
                    {tasks.map((t) => {
                      const c = t.config,
                        schedule = scheduleLabel(c.rule);
                      const selected = visible[current]?.id === t.id;
                      return (
                        <div
                          key={t.id}
                          data-automation-row={t.id}
                          data-automation-row-id={t.id}
                          data-current={selected || undefined}
                          role="button"
                          tabIndex={0}
                          aria-label={c.name + ', ' + schedule}
                          className={cn(
                            grid,
                            'bg-background hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 group relative min-h-12 cursor-pointer scroll-mt-8 py-1.5 text-left text-[13px] transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset',
                            selected && 'bg-accent text-accent-foreground',
                          )}
                          onFocus={() => {
                            focused.current = t.id;
                            select(t.id);
                          }}
                          onClick={() => {
                            select(t.id);
                            open(t);
                          }}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget || e.nativeEvent.isComposing) return;
                            if (!isRemote && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
                              e.preventDefault();
                              menu(t, e.currentTarget);
                            }
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              open(t);
                            }
                          }}
                          onContextMenu={
                            isRemote
                              ? undefined
                              : (e) => {
                                  e.preventDefault();
                                  select(t.id);
                                  menu(t, e.currentTarget, e.clientX, e.clientY);
                                }
                          }
                        >
                          <span className={cn(frozen, 'gap-2.5')}>
                            <AgentLabel compact value={c.agent} />
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate font-medium">{c.name}</span>
                              <span className="text-muted-foreground truncate text-xs" title={c.timezone || undefined}>
                                {c.surface === 'plugin'
                                  ? '插件动作 · '
                                  : c.pluginPlan
                                    ? '成功后执行插件 · '
                                    : c.surface === 'build'
                                      ? readPlan(c.buildPlan)?.mode === 'inspect'
                                        ? '巡检 · '
                                        : '构建 · '
                                      : c.buildPlan
                                        ? '成功后构建 · '
                                        : ''}
                                {schedule}
                              </span>
                            </span>
                          </span>
                          <span className="text-muted-foreground truncate" title={c.projectPath}>
                            {shortPath(c.projectPath)}
                          </span>
                          <span
                            className="text-muted-foreground inline-flex min-w-0 items-center gap-1.5 truncate pr-1 tabular-nums"
                            title={
                              c.enabled && !unavailable.has(t.id) && t.nextRunAt ? fullTime(t.nextRunAt, c.timezone) : undefined
                            }
                          >
                            {!c.enabled && <span aria-hidden className="border-muted-foreground size-1.5 rounded-full border" />}
                            {!c.enabled
                              ? '已暂停'
                              : unavailable.has(t.id)
                                ? '配置不可用'
                                : t.nextRunAt
                                  ? nextRunTime(t.nextRunAt, now)
                                  : '—'}
                          </span>
                          <LastRun task={t} run={last.get(t.id)} now={now} />
                          {!isRemote && (
                            <Button
                              className="size-7 justify-self-end"
                              size="icon-sm"
                              variant="ghost-muted"
                              aria-label={c.name + ' 的更多操作'}
                              aria-haspopup="menu"
                              onClick={(e) => {
                                e.stopPropagation();
                                select(t.id);
                                menu(t, e.currentTarget);
                              }}
                            >
                              <Ellipsis className="size-4" />
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
