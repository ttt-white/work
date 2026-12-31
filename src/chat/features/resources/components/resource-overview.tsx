import { Fragment, type ReactNode } from 'react';
import { ArrowDown, ChevronDown, ChevronRight, MessageSquare, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/class-names';
import type { ResourceMetrics, ResourceSnapshot } from '@/mygo';
import {
  formatCpu,
  formatMemory,
  groupResources,
  resourceProjects,
  sumResources,
  type ResourceRow,
  type ResourceSort,
} from '@/chat/features/resources/lib/resource-manager';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import type { BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import { useShell } from '@/chat/store';
import { projectNameFor } from '@/chat/features/sidebar/lib/sidebar-projects';
import { Button } from '@/chat/ui/button';

const resourceLine =
  'group/row relative flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md px-2 text-xs transition-colors hover:bg-accent';
const actionStyle =
  'text-muted-foreground hover:bg-background hover:text-destructive focus-visible:ring-ring inline-flex size-5 cursor-pointer items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40';

function MemorySummary({ snapshot, rows }: { snapshot: ResourceSnapshot; rows: ResourceRow[] }) {
  const total = snapshot.capacity;
  const owners = [
    { title: 'Work', color: 'bg-blue-500 dark:bg-blue-400', items: snapshot.app },
    { title: '智能体', color: 'bg-teal-500 dark:bg-teal-400', items: rows.filter((row) => row.agent || row.kind === 'chat') },
    { title: '其他终端', color: 'bg-foreground/45', items: rows.filter((row) => !row.agent && row.kind === 'pty') },
  ].map((owner) => ({ ...owner, memory: owner.items.length ? sumResources(owner.items)?.memory : 0 }));
  const tracked = owners.reduce((sum, owner) => sum + (owner.memory ?? 0), 0);
  const available = !!snapshot.app.length;
  const missing = rows.filter((row) => !row.metrics).length;
  return (
    <div
      className="border-(--work-divider) scrollbar-sleek max-h-[40%] shrink-0 overflow-y-auto border-b px-3 py-2 text-xs tabular-nums"
      data-memory-summary=""
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className="text-foreground min-w-0 font-medium">内存</span>
        <span className="text-muted-foreground ml-auto shrink-0 whitespace-nowrap">
          <span className="text-foreground">{available ? formatMemory(tracked) : '—'}</span>
          {total > 0 ? ` / ${formatMemory(total, true)}` : ''}
        </span>
      </div>
      <div className="mt-2 grid grid-cols-[repeat(3,minmax(0,auto))] justify-between gap-x-3">
        {owners.map(({ title, color, memory }, index) => (
          <div
            key={title}
            className={cn('flex min-w-0 flex-col gap-0.5', index === 1 && 'items-center', index === 2 && 'items-end')}
          >
            <span className="text-muted-foreground text-2xs flex max-w-full min-w-0 items-center gap-1">
              <span aria-hidden className={cn('inline-block size-2 shrink-0 rounded-sm', color)} />
              <span className="truncate">{title}</span>
            </span>
            <span className="text-foreground whitespace-nowrap">
              {available && memory !== undefined ? formatMemory(memory) : '—'}
            </span>
          </div>
        ))}
      </div>
      <div aria-hidden className="bg-foreground/[0.08] mt-2 flex h-1 overflow-hidden rounded-sm">
        {owners.map(({ title, color, memory }) => (
          <span
            key={title}
            className={cn('h-full', color)}
            style={{ width: `${(100 * (memory ?? 0)) / Math.max(1, total, tracked)}%` }}
          />
        ))}
      </div>
      {missing > 0 && <div className="text-muted-foreground text-2xs mt-1">{missing} 个会话未测量</div>}
    </div>
  );
}

function MetricPair({
  metrics,
  action,
  secondary,
}: {
  metrics: ResourceMetrics | null;
  action?: ReactNode;
  secondary?: boolean;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 whitespace-nowrap tabular-nums">
      <span className={cn('relative w-10 text-right', !metrics?.cpu && 'text-muted-foreground')}>
        <span className={cn(action && 'group-focus-within/row:invisible group-hover/row:invisible')}>
          {metrics ? formatCpu(metrics.cpu) : '—'}
        </span>
        {action && (
          <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center justify-end opacity-0 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100">
            {action}
          </span>
        )}
      </span>
      <span className={cn('w-14 text-right', (!metrics || secondary) && 'text-muted-foreground')}>
        {metrics ? formatMemory(metrics.memory) : '—'}
      </span>
    </div>
  );
}

export function ResourceOverview({
  view,
  rows,
  snapshot,
  focus,
  requestEnd,
  remove,
  catalog,
  disabled,
}: {
  view: {
    sort: ResourceSort;
    setSort: (sort: ResourceSort) => void;
    collapsed: ReadonlySet<string>;
    toggle: (id: string) => void;
  };
  rows: ResourceRow[];
  snapshot: ResourceSnapshot;
  focus: (row: ResourceRow) => void;
  requestEnd: (rows: ResourceRow[]) => void;
  remove: (cards: BoardCard[]) => void;
  catalog: WorktreeCatalog;
  disabled: boolean;
}) {
  const { sort, setSort, collapsed, toggle } = view;
  const { shell } = useShell();
  const repos = resourceProjects(
    groupResources(rows, sort),
    sort,
    (path) => catalog.byPath.get(path)?.repository ?? { path, name: projectNameFor(path, shell.workspace.recent) },
  );
  const headers = repos.length > 1;
  const heading = (key: ResourceSort, label: string, style: string) => (
    <Button variant="plain"
      type="button"
      aria-pressed={sort === key}
      className={cn(
        'text-muted-foreground hover:text-foreground flex cursor-pointer items-center gap-0.5',
        style,
        sort === key && 'text-foreground',
      )}
      onClick={() => setSort(key)}
    >
      {key === 'name' && label}
      {sort === key && <ArrowDown aria-hidden className="size-2.5" />}
      {key !== 'name' && label}
    </Button>
  );
  return (
    <>
      <MemorySummary snapshot={snapshot} rows={rows} />
      <div className="text-muted-foreground flex h-7 shrink-0 items-center gap-2 px-3 text-[11px]">
        {heading('name', '名称', 'min-w-0 flex-1')}
        {heading('cpu', 'CPU', 'w-10 justify-end')}
        {heading('memory', '内存', 'w-14 justify-end')}
      </div>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto p-1" data-resource-tree="">
        {repos.map((repo) => {
          const expanded = !headers || !collapsed.has(repo.id);
          return (
            <div key={repo.id}>
              {headers && (
                <Button variant="plain"
                  type="button"
                  className={cn(resourceLine, 'w-full cursor-pointer')}
                  aria-expanded={expanded}
                  aria-label={`${expanded ? '折叠' : '展开'}项目 ${repo.title}`}
                  onClick={() => toggle(repo.id)}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium">
                    {expanded ? (
                      <ChevronDown className="text-muted-foreground size-3 shrink-0" />
                    ) : (
                      <ChevronRight className="text-muted-foreground size-3 shrink-0" />
                    )}
                    <span className="truncate">{repo.title}</span>
                  </span>
                  <MetricPair metrics={repo.metrics} />
                </Button>
              )}
              {expanded &&
                repo.groups.map((group) => {
                  const expanded = !collapsed.has(group.id);
                  const card = catalog.byPath.get(group.workspace);
                  const reason = card ? catalog.block(card) : undefined;
                  const target = group.rows.find((row) => row.binding);
                  return (
                    <Fragment key={group.id}>
                      <div className={resourceLine}>
                        <div className={cn('flex min-w-0 flex-1 items-center gap-1.5', headers && 'pl-[18px]')}>
                          <Button variant="plain"
                            type="button"
                            tooltip
                            aria-label={expanded ? '折叠工作区' : '展开工作区'}
                            aria-expanded={expanded}
                            onClick={() => toggle(group.id)}
                            className="text-muted-foreground -m-1 shrink-0 cursor-pointer p-1"
                          >
                            {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                          </Button>
                          <Button variant="plain"
                            type="button"
                            className="min-w-0 flex-1 cursor-pointer truncate text-left font-medium"
                            title={group.workspace}
                            onClick={() => (target ? focus(target) : toggle(group.id))}
                          >
                            {group.title}
                          </Button>
                        </div>
                        <MetricPair
                          metrics={group.metrics}
                          action={
                            card ? (
                              <Button variant="plain"
                                type="button"
                                className={cn(actionStyle, reason && 'disabled:pointer-events-auto disabled:cursor-not-allowed')}
                                disabled={!!reason || catalog.loading || catalog.locked || disabled}
                                aria-label={`删除工作区 ${group.title}`}
                                tooltip={reason || true}
                                onClick={() => remove([card])}
                              >
                                <Trash2 className="size-3" />
                              </Button>
                            ) : null
                          }
                        />
                      </div>
                      {expanded &&
                        group.rows.map((row) => (
                          <div className={resourceLine} key={row.id} data-resource-session={row.id}>
                            <Button variant="plain"
                              type="button"
                              disabled={!row.binding}
                              onClick={() => focus(row)}
                              title={`${row.title} · ${row.process} · PID ${row.pid || '—'}`}
                              className={cn(
                                'flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left disabled:cursor-default',
                                headers ? 'pl-9' : 'pl-[18px]',
                              )}
                            >
                              <span className="text-muted-foreground flex size-3 shrink-0 items-center justify-center">
                                {row.kind === 'chat' ? (
                                  <MessageSquare className="size-3" />
                                ) : (
                                  <span
                                    className={cn(
                                      'size-1.5 rounded-full',
                                      row.orphan ? 'bg-status-warning' : 'bg-status-success',
                                    )}
                                  />
                                )}
                              </span>
                              <span className="truncate">{row.title}</span>
                            </Button>
                            <MetricPair
                              metrics={row.metrics}
                              secondary
                              action={
                                !row.otherWindow ? (
                                  <Button variant="plain"
                                    type="button"
                                    className={actionStyle}
                                    disabled={disabled}
                                    aria-label={`终止会话 ${row.title}`}
                                    tooltip="终止会话"
                                    onClick={() => requestEnd([row])}
                                  >
                                    <X className="size-3.5" />
                                  </Button>
                                ) : null
                              }
                            />
                          </div>
                        ))}
                    </Fragment>
                  );
                })}
            </div>
          );
        })}
        <Button variant="plain"
          type="button"
          className={cn(resourceLine, 'w-full cursor-pointer')}
          aria-expanded={!collapsed.has('app')}
          onClick={() => toggle('app')}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium">
            {collapsed.has('app') ? (
              <ChevronRight className="text-muted-foreground size-3" />
            ) : (
              <ChevronDown className="text-muted-foreground size-3" />
            )}
            Work
          </span>
          <MetricPair metrics={sumResources(snapshot.app)} />
        </Button>
        {!collapsed.has('app') &&
          snapshot.app.map((proc) => (
            <div key={proc.pid} className={resourceLine}>
              <span title={`PID ${proc.pid}`} className="min-w-0 flex-1 truncate pl-9">
                {proc.name}
              </span>
              <MetricPair metrics={proc.metrics} />
            </div>
          ))}
      </div>
    </>
  );
}

export function OrphanBanner({
  rows,
  cleanup,
  requestEnd,
  disabled,
}: {
  rows: ResourceRow[];
  cleanup: () => void;
  requestEnd: () => void;
  disabled: boolean;
}) {
  if (!rows.length) return null;
  return (
    <div className="shrink-0 px-3 pt-2 pb-1">
      <div className="border-status-warning-border bg-status-warning-background flex items-center justify-between gap-2 rounded-md border py-1.5 pr-2 pl-2.5">
        <span className="text-status-warning-text truncate text-xs font-medium">{rows.length} 个孤立终端</span>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="xs" variant="destructive" disabled={disabled} onClick={requestEnd}>
            全部结束
          </Button>
          <Button size="xs" variant="secondary" onClick={cleanup}>
            清理
            <ChevronRight />
          </Button>
        </div>
      </div>
    </div>
  );
}
