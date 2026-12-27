import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { Checkbox } from '@/chat/ui/checkbox';
import { useEffect, useState } from 'react';
import * as Dialog from 'radix-ui/dialog';
import {
  ArrowDownUp,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  File,
  Folder,
  LoaderCircle,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { AppService, type WorkspaceSpace } from '@/mygo';
import { useShell } from '@/chat/store';
import { formatMemory, toggleResourceKey } from '@/chat/lib/resource-manager';
import { matchesCard, type BoardCard } from '@/chat/lib/workspace-board';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import type { WorkspaceSpaceModel } from '@/chat/lib/use-workspace-space';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';

const cardStyle =
  'border-transparent bg-(--work-field) flex items-center justify-between gap-2 rounded-lg border px-3 py-2';
function formatBytes(value: number) {
  return value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${Math.round(value / 1024)} KB` : formatMemory(value);
}
function SpaceAction({ space }: { space: WorkspaceSpaceModel }) {
  return (
    <Button
      type="button"
      size="xs"
      variant="secondary"
      className="rounded-md"
      disabled={!space.progress && !space.available}
      onClick={() => (space.progress ? space.cancel() : void space.scan())}
    >
      {space.progress ? (
        <>
          <LoaderCircle className="size-3 animate-spin" />
          取消
        </>
      ) : space.report ? (
        '重新扫描'
      ) : (
        '扫描'
      )}
    </Button>
  );
}
export function CleanupCards({
  space,
  count,
  review,
  endOrphans,
  disabled,
}: {
  space: WorkspaceSpaceModel;
  count: number;
  review: (type: 'cleanup' | 'space') => void;
  endOrphans: () => void;
  disabled: boolean;
}) {
  const { progress, report, cancelled, unavailable } = space;
  const status = progress
    ? `正在扫描 ${progress.done}/${progress.total}`
    : cancelled
      ? '已取消'
      : report
        ? report.entries.every((row) => row.error)
          ? '扫描失败'
          : formatBytes(space.linkedBytes)
        : '未扫描';
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3" data-resource-cleanup="">
      <div className={cn(cardStyle, count > 0 && 'border-status-warning-border bg-status-warning-background')}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className={cn('truncate text-xs font-medium', count > 0 && 'text-status-warning-text')}>
            {count ? `${count} 个孤立终端` : '孤立终端'}
          </span>
          <span className="text-2xs text-muted-foreground truncate">{count ? '正在运行但无打开的标签页' : '没有孤立终端'}</span>
        </div>
        <Button
          size="xs"
          className="rounded-md"
          variant={count ? 'destructive' : 'secondary'}
          disabled={!count || disabled}
          onClick={endOrphans}
        >
          全部结束
        </Button>
      </div>
      <div className={cardStyle}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-xs font-medium">工作区</span>
          <span className="text-2xs text-muted-foreground truncate">移除已合并或过时的工作树</span>
        </div>
        <Button size="xs" className="rounded-md" variant="secondary" onClick={() => review('cleanup')}>
          清理
          <ChevronRight className="size-3" />
        </Button>
      </div>
      <div className={cardStyle}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 truncate text-xs font-medium">
            空间<span className="text-3xs text-muted-foreground">测试版</span>
          </span>
          <span
            role="status"
            title={
              report
                ? `已链接的工作树占用 ${formatBytes(space.linkedBytes)} · ${report.entries.length} 个工作区 · ${unavailable} 个不完整 · ${new Date(report.time).toLocaleString()}`
                : status
            }
            className="text-2xs text-muted-foreground truncate"
          >
            {status}
            {unavailable > 0 ? ` · ${unavailable} 个不完整` : ''}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SpaceAction space={space} />
          <Button
            size="xs"
            className="rounded-md"
            variant={report && !progress ? 'default' : 'secondary'}
            onClick={() => review('space')}
          >
            评审
          </Button>
        </div>
      </div>
    </div>
  );
}
const presets = { all: '全部', merged: '已合并', idle: '空闲 30 天以上', clean: '无更改', changed: '有更改' } as const;
type Preset = keyof typeof presets;
type ReviewProps = {
  view: 'cleanup' | 'space';
  space: WorkspaceSpaceModel;
  catalog: WorktreeCatalog;
  close: () => void;
  remove: (cards: BoardCard[]) => void;
};
export function WorkspaceReview({ view, space, catalog, close, remove }: ReviewProps) {
  const { actions, shell } = useShell();
  const cleanup = view === 'cleanup';
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Preset>('all');
  const [reverse, setReverse] = useState(false);
  const [selected, setSelected] = useState(() => new Set<string>());
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [metadata, setMetadata] = useState<Map<string, WorkspaceSpace>>(new Map());
  const [asOf] = useState(Date.now);
  const locations = JSON.stringify(
    catalog.allCards.filter((c) => !c.primary).map((c) => [c.id, c.repository.path, c.removalKey]),
  );
  useEffect(() => {
    if (!cleanup || catalog.loading) return;
    const controller = new AbortController();
    const queue: [string, string][] = JSON.parse(locations);
    const worker = async () => {
      while (!controller.signal.aborted) {
        const next = queue.shift();
        if (!next) return;
        const [id, path] = next;
        try {
          const row = await AppService.inspectWorkspaceSpace.with({ signal: controller.signal })(path, id, false);
          if (!controller.signal.aborted) setMetadata((old) => new Map(old).set(id, row));
        } catch {
          /* Unknown evidence does not qualify as merged or idle. */
        }
      }
    };
    void Promise.all([worker(), worker()]);
    return () => controller.abort();
  }, [cleanup, locations, catalog.loading]);
  const cards = catalog.allCards
    .filter((card) => !card.primary)
    .map((card) => {
      const facts = metadata.get(card.id);
      const visited = shell.workspaceActivity.get(card.registeredPath ?? card.path)?.visited ?? 0;
      const last = Math.max(visited, facts?.lastCommit ?? 0);
      const reason = catalog.block(card);
      const tags = new Set<Preset>(['all', card.dirty ? 'changed' : 'clean']);
      if (facts?.merged) tags.add('merged');
      if (last && asOf - last >= 30 * 86400000) tags.add('idle');
      return { card, tags, last, reason };
    });
  const shown = cards
    .filter((row) => row.tags.has(filter) && matchesCard(row.card, query))
    .sort((a, b) => (!a.last || !b.last ? Number(!a.last) - Number(!b.last) : reverse ? b.last - a.last : a.last - b.last));
  const allowed = shown.filter((row) => !row.reason);
  const allSelected = !!allowed.length && allowed.every((row) => selected.has(row.card.removalKey));
  const chosen = cards.filter((row) => !row.reason && selected.has(row.card.removalKey)).map((row) => row.card);
  const entries =
    space.report?.entries.filter(({ location }) =>
      `${location.name} ${location.path}`.toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  if (reverse) entries.reverse();
  const openRow = async (card: BoardCard) => {
    if (await catalog.activate(card)) {
      actions.closeSettings();
      close();
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next && !catalog.writing) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/35" />
        <Dialog.Content
          className="bg-popover text-popover-foreground fixed top-1/2 left-1/2 z-[81] flex h-[min(720px,90dvh)] w-[calc(100vw-3rem)] max-w-[640px] -translate-1/2 flex-col gap-3 overflow-hidden rounded-lg border border-floating-border py-4 shadow-floating"
          data-workspace-review={view}
        >
          <div className="flex items-center gap-2 px-4">
            {cleanup && (
              <Checkbox
                aria-label="全选可移除的工作树"
                checked={allSelected}
                disabled={!allowed.length}
                onCheckedChange={() =>
                  setSelected((old) => {
                    const next = new Set(old);
                    for (const { card } of allowed) {
                      if (allSelected) next.delete(card.removalKey);
                      else next.add(card.removalKey);
                    }
                    return next;
                  })
                }
              />
            )}
            <Dialog.Title className="mr-auto text-sm font-semibold">{cleanup ? '检查工作区' : '工作区空间'}</Dialog.Title>
            {cleanup ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={catalog.loading}
                aria-label="刷新工作区"
                onClick={catalog.refresh}
              >
                <RefreshCw />
              </Button>
            ) : (
              <SpaceAction space={space} />
            )}
            <Dialog.Close asChild>
              <Button size="icon-xs" variant="ghost-muted" aria-label="关闭">
                <X />
              </Button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="text-muted-foreground px-4 text-xs">
            {cleanup
              ? '选择要移除的关联工作树。保留本地分支，受保护的工作树无法移除。'
              : space.progress
                ? `正在扫描 ${space.progress.done} / ${space.progress.total}，你可以离开此页面。`
                : space.report
                  ? `已关联工作树占用 ${formatBytes(space.linkedBytes)} · ${space.report.entries.length} 个工作区 · ${new Date(space.report.time).toLocaleString()}`
                  : '尚未扫描工作区磁盘使用情况'}
          </Dialog.Description>
          {cleanup && (
            <div className="flex flex-wrap gap-1.5 px-4">
              {(Object.keys(presets) as Preset[]).map((id) => (
                <Button
                  type="button"
                  size="xs"
                  key={id}
                  variant={id === filter ? 'secondary' : 'ghost-muted'}
                  aria-pressed={id === filter}
                  onClick={() => setFilter(id)}
                >
                  {presets[id]}
                  <span className="tabular-nums opacity-60">{cards.filter((row) => row.tags.has(id)).length}</span>
                </Button>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 px-4">
            <Input
              surface="plain"
              type="search"
              className="work-search text-foreground focus-visible:ring-ring flex-1 outline-none focus-visible:ring-1"
              placeholder="筛选工作区"
              aria-label="筛选工作区"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
            <Button variant="outline" size="xs" onClick={() => setReverse(!reverse)}>
              <ArrowDownUp />
              {cleanup ? (reverse ? '最新优先' : '最早优先') : reverse ? '最小优先' : '最大优先'}
            </Button>
          </div>
          {catalog.data?.failures.length ? (
            <div role="alert" className="text-destructive max-h-16 overflow-auto px-4 text-xs">
              {catalog.data.failures.join('、')}
            </div>
          ) : null}
          <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-3">
            {cleanup
              ? shown.map(({ card, tags, reason, last }) => (
                  <div key={card.id} className="hover:bg-accent flex items-center gap-2 rounded-md px-2 py-2 text-xs">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <Checkbox
                        aria-label={card.name}
                        disabled={!!reason}
                        checked={!reason && selected.has(card.removalKey)}
                        onCheckedChange={() => setSelected((old) => toggleResourceKey(old, card.removalKey))}
                      />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="truncate font-medium" title={card.path}>
                          {card.name}
                        </span>
                        <span className="text-muted-foreground text-2xs truncate" title="按最近访问或最近提交时间排序">
                          {card.repository.name} · {last ? new Date(last).toLocaleDateString() : '未知'}
                        </span>
                      </span>
                    </label>
                    <span className="text-muted-foreground text-2xs max-w-[45%] truncate" ref={titleOnOverflow(reason)}>
                      {reason ?? (tags.has('merged') ? '已合并' : tags.has('idle') ? '空闲 30 天以上' : '无更改')}
                    </span>
                    <Button
                      type="button"
                      aria-label={`打开 ${card.name}`}
                      size="icon-xs"
                      variant="ghost-muted"
                      onClick={() => void openRow(card)}
                    >
                      <ArrowUpRight />
                    </Button>
                  </div>
                ))
              : entries.map(({ location, space: row, error }) => {
                  const card = catalog.allCards.find((item) => item.id === location.id);
                  const isOpen = expanded.has(location.id);
                  const reason = card ? catalog.block(card) : undefined;
                  return (
                    <div key={location.id} className="border-border/40 border-b py-1 text-xs">
                      <div className="hover:bg-accent flex items-center gap-2 rounded-md px-1.5 py-2">
                        <Button
                          variant="plain"
                          type="button"
                          disabled={!row}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                          title={location.path}
                          aria-expanded={isOpen}
                          onClick={() => setExpanded((old) => toggleResourceKey(old, location.id))}
                        >
                          {isOpen ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />}
                          <span className="truncate">{location.name}</span>
                        </Button>
                        <span className="text-muted-foreground text-2xs">
                          {card?.primary ? '主工作区' : card ? '已链接' : '文件夹'}
                        </span>
                        <span className="font-mono tabular-nums" title={error}>
                          {row ? `${row.partial ? '≥ ' : ''}${formatBytes(row.bytes)}` : '不可用'}
                        </span>
                        {card && (
                          <Button
                            variant="ghost-muted"
                            size="icon-xs"
                            aria-label={`打开 ${location.name}`}
                            onClick={() => void openRow(card)}
                          >
                            <ArrowUpRight />
                          </Button>
                        )}
                        {card && !card.primary && (
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            className="hover:text-destructive disabled:pointer-events-auto disabled:cursor-not-allowed"
                            disabled={!!reason || catalog.locked || catalog.loading}
                            aria-label={`移除 ${location.name}`}
                            tooltip={reason || true}
                            onClick={() => remove([card])}
                          >
                            <Trash2 />
                          </Button>
                        )}
                      </div>
                      {error && <div className="text-2xs text-destructive px-3">{error}</div>}
                      {isOpen && row && (
                        <div className="text-2xs text-muted-foreground pr-2 pl-7">
                          {row.partial && <div>部分目录无法读取或已达到扫描上限</div>}
                          {row.items.length === 80 && <div>显示占用空间最大的 80 项</div>}
                          {row.items.map((item) => (
                            <div className="flex h-6 items-center gap-2" key={item.name}>
                              {item.directory ? <Folder className="size-3 shrink-0" /> : <File className="size-3 shrink-0" />}
                              <span className="mr-auto truncate select-text" ref={titleOnOverflow(item.name)}>
                                {item.name}
                              </span>
                              <span className="tabular-nums">{formatBytes(item.bytes)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
            {(cleanup ? !shown.length : !entries.length) && (
              <p className="text-muted-foreground p-6 text-center text-xs">
                {catalog.loading || space.progress
                  ? '加载中…'
                  : cleanup || space.report
                    ? '没有匹配的工作区'
                    : '点击扫描以检查磁盘占用'}
              </p>
            )}
          </div>
          {cleanup && (
            <div className="border-border flex items-center gap-2 border-t px-4 pt-3">
              <span className="text-muted-foreground mr-auto text-xs">已选择 {chosen.length} 项</span>
              <Dialog.Close asChild>
                <Button size="sm" variant="outline">
                  取消
                </Button>
              </Dialog.Close>
              <Button
                size="sm"
                variant="destructive"
                disabled={!chosen.length || catalog.loading || catalog.locked}
                onClick={() => remove(chosen)}
              >
                移除工作树
              </Button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
