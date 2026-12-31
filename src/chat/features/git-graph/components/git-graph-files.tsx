import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Ellipsis,
  Filter,
  List,
  ListTree,
  Search,
} from 'lucide-react';
import type { FileChange } from '@/mygo';
import { cn } from '@/lib/class-names';
import { useShell } from '@/chat/store';
import { diffExtension, diffTreeRows, toggleMember } from '@/chat/features/source-control/lib/combined-diff';
import { visibleRowIndexes } from '@/chat/shared/lib/visible-rows';
import { historicalFile, type CommitView, type CompareView } from '@/chat/features/source-control/lib/git-review';
import { graphTotals } from '@/chat/features/git-graph/lib/git-graph-tools';
import { useGraphReviews } from '@/chat/features/git-graph/lib/use-graph-reviews';
import { useDiffPreferences } from '@/chat/features/source-control/lib/use-diff-preferences';
import { fileName, fileParent } from '@/chat/features/files/lib/workspace-files';
import { Button } from '@/chat/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/chat/ui/select';
import { Input } from '@/chat/ui/input';
import { Checkbox } from '@/chat/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { FileTypeIcon } from '../../files/components/file-type-icon';
import { ContextMenu, copyTextToClipboard, type ContextMenuState } from '../../../shared/components/context-menu';
import { CommitDiffContent, CommitFileCache } from '../../source-control/components/commit-diff-content';
import { GraphSplitter } from './git-graph-tools';

const status: Record<string, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
  copied: '复制',
  'type-changed': '类型变化',
};
const empty = new Set<string>();
const rowHeight = 22;
export type GraphPreviewLayout = { width: number; initial: number; max: number; resize: (width: number) => void };
type Props = {
  root: string;
  groupId: string;
  view: CommitView | CompareView;
  base: string;
  entries: FileChange[];
  legacy?: boolean;
  active?: string;
  navigate?: (entry: FileChange) => void;
  summary?: ReactNode;
  toolbar?: ReactNode;
  previewLayout?: GraphPreviewLayout | undefined;
};
export function GraphFiles({
  root,
  groupId,
  view,
  base,
  entries,
  legacy,
  active,
  navigate,
  previewLayout,
  summary,
  toolbar,
}: Props) {
  const { actions, shell } = useShell();
  const { reviewed, toggle } = useGraphReviews(root, base, view.hash);
  const [sort, setSort] = useState('path');
  const [flat, setFlat] = useState(true);
  const [query, setQuery] = useState('');
  const [unread, setUnread] = useState(false);
  const [states, setStates] = useState(empty);
  const [excluded, setExcluded] = useState(empty);
  const [collapsed, collapse] = useState(empty);
  const [focus, setFocus] = useState('');
  const [selected, select] = useState('');
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 300 });
  const totals = useMemo(() => graphTotals(entries), [entries]);
  const count = useMemo(() => entries.reduce((n, f) => n + Number(reviewed.has(f.path)), 0), [entries, reviewed]);
  const extensions = useMemo(() => [...new Set(entries.map((f) => diffExtension(f.path)))].sort(), [entries]);
  const available = useMemo(() => [...new Set(entries.map((f) => f.status))], [entries]);
  const filtered = useMemo(() => {
    const changes = states.size ? entries.filter((f) => states.has(f.status)) : entries;
    if (!flat || navigate) return changes;
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const key = sort === 'name' ? fileName : (path: string) => path;
    return [...changes].sort((a, b) => collator.compare(key(a.path), key(b.path)));
  }, [entries, states, sort, flat, navigate]);
  const hidden = unread ? reviewed : empty;
  const rows = useMemo(
    () => diffTreeRows(filtered, query, excluded, hidden, collapsed, flat),
    [filtered, query, excluded, hidden, collapsed, flat],
  );
  const folders = useMemo(
    () =>
      flat
        ? []
        : diffTreeRows(filtered, query, excluded, hidden, empty)
            .filter((row) => row.kind === 'folder')
            .map((row) => row.key),
    [flat, filtered, query, excluded, hidden],
  );
  const visible = useMemo(() => rows.filter((row) => row.kind === 'file'), [rows]);
  const previewFile = useMemo(
    () => (selected ? (visible.find((row) => row.key === selected) ?? visible[0])?.entry : visible[0]?.entry),
    [selected, visible],
  );
  const selectedPath = active ?? (previewLayout ? previewFile?.path : selected);
  const sync = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const top = Math.max(0, el.scrollTop),
      height = el.clientHeight;
    setViewport((old) => (old.top === top && old.height === height ? old : { top, height }));
  }, []);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    sync();
    return () => observer.disconnect();
  }, [sync]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    sync();
  }, [query, flat, states, excluded, unread, sort, sync]);
  useLayoutEffect(() => {
    sync();
  }, [rows, sync]);
  const focused = useMemo(() => (focus ? rows.findIndex((row) => row.key === focus) : -1), [focus, rows]);
  const indexes = visibleRowIndexes(rows.length, rowHeight, viewport.top, Math.min(2050, viewport.height), focused, 7);
  const changed = !!(states.size || excluded.size || unread || query);
  const open = (entry: FileChange, event?: MouseEvent, force = false) => {
    select(entry.path);
    const split = event && (event.altKey || event.shiftKey || event.metaKey || event.ctrlKey);
    if (previewLayout && !force && !split) return;
    if (navigate && !force && !split) {
      navigate(entry);
      return;
    }
    actions.openGitView(
      historicalFile(view, entry),
      split ? 'split' : force || (event?.detail ?? 0) > 1 ? 'permanent' : 'preview',
      groupId,
    );
  };
  function move(direction: number) {
    const index = visible.findIndex((row) => row.key === selectedPath);
    const next =
      visible[index < 0 ? (direction > 0 ? 0 : visible.length - 1) : (index + direction + visible.length) % visible.length];
    if (!next) return;
    const top = rows.indexOf(next) * rowHeight;
    if (list.current) list.current.scrollTop = Math.max(0, top - viewport.height / 2);
    select(next.key);
    if (navigate) navigate(next.entry);
    else
      requestAnimationFrame(() =>
        list.current
          ?.querySelector<HTMLButtonElement>('[data-graph-index="' + rows.indexOf(next) + '"]')
          ?.focus({ preventScroll: true }),
      );
  }
  function context(e: MouseEvent, entry: FileChange) {
    e.preventDefault();
    e.stopPropagation();
    const path = entry.path;
    const historyPath = entry.status === 'deleted' && base ? (entry.oldPath ?? path) : path;
    const hash = entry.status === 'deleted' && base ? base : view.hash;
    setMenu({
      x: e.clientX,
      y: e.clientY,
      label: '文件操作',
      items: [
        { id: 'open', label: '打开历史版本差异', onSelect: () => open(entry, undefined, true) },
        {
          id: 'current',
          label: '打开当前文件',
          disabled: !shell.workspace.files.includes(path) && entry.status === 'deleted',
          onSelect: () => actions.openFile(path, groupId),
        },
        { id: 'copy', label: '复制相对路径', onSelect: () => copyTextToClipboard(path) },
        ...(!legacy
          ? [
              {
                id: 'history',
                label: '查看文件历史',
                onSelect: () =>
                  actions.openGitView({ kind: 'file-history', hash, path: historyPath, directory: false }, 'permanent', groupId),
              },
            ]
          : []),
        { id: 'review', label: reviewed.has(path) ? '标记为未审阅' : '标记为已审阅', onSelect: () => toggle(path) },
      ],
    });
  }
  return (
    <div className="@container/files flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="bg-muted/60 flex shrink-0 flex-wrap items-center gap-0.5 border-b px-1 py-0.5 text-[11px] tabular-nums">
        {!navigate && flat && (
          <Select value={sort} onValueChange={setSort}>
            <SelectTrigger
              size="xs"
              aria-label="文件排序"
              className="hover:bg-accent h-6 border-transparent bg-transparent px-1 shadow-none"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="path" className="text-xs">
                按路径排序
              </SelectItem>
              <SelectItem value="name" className="text-xs">
                按文件名排序
              </SelectItem>
            </SelectContent>
          </Select>
        )}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          tooltip
          aria-label={flat ? '显示文件树' : '显示文件列表'}
          onClick={() => setFlat(!flat)}
        >
          {flat ? <ListTree /> : <List />}
        </Button>
        {!flat && !!folders.length && (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            tooltip
            aria-label={collapsed.size ? '展开全部目录' : '折叠全部目录'}
            onClick={() => collapse(collapsed.size ? empty : new Set(folders))}
          >
            {collapsed.size ? <ChevronsUpDown /> : <ChevronsDownUp />}
          </Button>
        )}
        <Popover>
          <PopoverTrigger asChild>
            <Button variant={changed ? 'secondary' : 'ghost-muted'} size="icon-xs" tooltip aria-label="筛选文件">
              <Filter />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            aria-label="筛选文件"
            align="end"
            className="scrollbar-sleek flex max-h-[min(26rem,var(--radix-popover-content-available-height))] w-56 flex-col gap-2 overflow-auto p-3 text-xs"
          >
            <div className="text-muted-foreground flex justify-between">
              {Object.entries(totals.groups).map(([name, value]) => (
                <span key={name}>
                  {name} {value}
                </span>
              ))}
            </div>
            <label className="flex items-center gap-2 border-y py-2">
              <Checkbox checked={unread} onCheckedChange={() => setUnread(!unread)} />
              仅显示未审阅文件
            </label>
            <span className="font-medium">文件状态</span>
            <div className="flex flex-wrap gap-1">
              {available.map((key) => (
                <Button
                  key={key}
                  variant={states.has(key) ? 'secondary' : 'outline'}
                  size="xs"
                  aria-pressed={states.has(key)}
                  onClick={() => setStates((prev) => toggleMember(prev, key))}
                >
                  {status[key] ?? key}
                </Button>
              ))}
            </div>
            <span className="font-medium">文件扩展名</span>
            <div className="flex max-h-40 shrink-0 flex-col gap-2 overflow-auto">
              {extensions.map((ext) => (
                <label className="flex items-center gap-2" key={ext}>
                  <Checkbox checked={!excluded.has(ext)} onCheckedChange={() => setExcluded((prev) => toggleMember(prev, ext))} />
                  {ext || '无扩展名'}
                </label>
              ))}
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setStates(empty);
                setUnread(false);
                setExcluded(empty);
                setQuery('');
              }}
            >
              重置筛选条件
            </Button>
          </PopoverContent>
        </Popover>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          tooltip
          aria-label="上一个文件"
          disabled={!visible.length}
          onClick={() => move(-1)}
        >
          <ArrowUp />
        </Button>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          tooltip
          aria-label="下一个文件"
          disabled={!visible.length}
          onClick={() => move(1)}
        >
          <ArrowDown />
        </Button>

        <div className="order-first flex min-w-0 basis-full items-center gap-1 px-1 @min-[505px]/files:order-none @min-[505px]/files:basis-auto">
          <div className="flex min-w-0 items-center gap-1 @min-[505px]/files:hidden @min-[695px]/files:flex">
            <span className="shrink-0">
              {changed ? visible.length + '/' : ''}
              {entries.length} 个文件
            </span>
            <span className="truncate text-(--git-decoration-added)">+{totals.added.toLocaleString()}</span>
            <span className="truncate text-(--git-decoration-deleted)">−{totals.removed.toLocaleString()}</span>
          </div>
          <span className="text-muted-foreground ml-auto shrink-0 px-1" aria-live="polite">
            已审阅 {count}/{entries.length}
          </span>
        </div>
        <label className="relative ml-auto max-w-48 min-w-20 flex-1">
          <Search className="text-muted-foreground absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            density="compact"
            className="h-6 pl-7"
            placeholder="搜索文件…"
            aria-label="搜索文件"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {toolbar}
      </div>
      <div
        className="bg-muted h-px shrink-0"
        role="progressbar"
        aria-label="审阅进度"
        aria-valuemax={entries.length}
        aria-valuenow={count}
      >
        <div
          className="h-full bg-(--git-decoration-added)"
          style={{ width: (count / Math.max(1, entries.length)) * 100 + '%' }}
        />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          data-graph-files=""
          className={cn(
            '@container/list flex min-h-0 min-w-0 flex-col overflow-hidden text-xs',
            previewLayout ? 'shrink-0' : 'flex-1',
          )}
          style={{ width: previewLayout?.width }}
        >
          {flat && (
            <div className="flex h-6 shrink-0 items-center border-b pr-7 pl-6 text-[11px] font-medium">
              <span className="w-[44%] border-r pl-1">文件名</span>
              <span className="pl-2">路径</span>
            </div>
          )}
          <div ref={list} onScroll={sync} className="scrollbar-sleek min-h-0 flex-1 overflow-auto overscroll-contain">
            {!rows.length && (
              <div role="status" className="text-muted-foreground p-3 text-center">
                {!entries.length ? '没有文件更改' : unread && count === entries.length ? '全部文件已审阅' : '没有匹配的文件'}
              </div>
            )}
            <div className="relative" style={{ height: rows.length * rowHeight }}>
              {indexes.map((index) => {
                const row = rows[index]!;
                const style = { top: index * rowHeight, height: rowHeight, paddingLeft: Math.min(100, 8 + row.depth * 12) };
                if (row.kind === 'folder')
                  return (
                    <Button
                      variant="plain"
                      className="text-muted-foreground hover:bg-accent absolute flex w-full items-center gap-1 pr-3 text-xs"
                      key={row.key}
                      style={style}
                      onClick={() => collapse((prev) => toggleMember(prev, row.key))}
                      aria-expanded={!row.closed}
                    >
                      <ChevronDown className={cn('size-3', row.closed && '-rotate-90')} />
                      <span className="min-w-0 flex-1 truncate text-left">{row.name}</span>
                      {row.count}
                    </Button>
                  );
                const { entry } = row;
                const { path } = entry;
                const done = reviewed.has(path);
                const color = 'var(--git-decoration-' + (entry.status === 'type-changed' ? 'modified' : entry.status) + ')';
                return (
                  <div
                    key={path}
                    className={cn(
                      'group hover:bg-accent absolute flex w-full items-center gap-1 pr-1',
                      selectedPath === path && 'bg-foreground/14',
                    )}
                    style={style}
                    onContextMenu={(e) => context(e, entry)}
                    onFocus={() => setFocus(path)}
                    onBlur={() => setFocus('')}
                  >
                    <Checkbox
                      className="size-3.5 shrink-0"
                      aria-label={'已审阅 ' + path}
                      checked={done}
                      onCheckedChange={() => {
                        if (!toggle(path)) actions.notifyToast('存储空间不足，本次审阅进度仅在当前窗口保留');
                      }}
                    />
                    <Button
                      variant="plain"
                      data-testid="git-history-commit-file"
                      data-graph-index={index}
                      aria-current={previewLayout && selectedPath === path ? 'true' : undefined}
                      className="flex h-full min-w-0 flex-1 items-center gap-1 text-left text-xs"
                      title={(entry.oldPath ? entry.oldPath + ' → ' : '') + path + ' · ' + status[entry.status]}
                      onClick={(e) => open(entry, e)}
                      onDoubleClick={(e) => open(entry, e, true)}
                      onKeyDown={(e) => {
                        if (!previewLayout || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                        e.preventDefault();
                        move(e.key === 'ArrowDown' ? 1 : -1);
                      }}
                    >
                      <span
                        className={cn(
                          'flex min-w-0 items-center gap-1',
                          flat ? 'w-[44%]' : 'flex-1',
                          done && 'text-muted-foreground',
                        )}
                      >
                        <FileTypeIcon path={path} className="size-3.5 shrink-0" style={{ color }} />
                        <span className="min-w-0 truncate">{fileName(path)}</span>
                      </span>
                      {flat && (
                        <span className="text-muted-foreground min-w-0 flex-1 truncate pl-1 text-[11px]">{fileParent(path)}</span>
                      )}
                      <span className="hidden font-mono text-[10px] text-(--git-decoration-added) @min-[370px]/list:inline">
                        +{entry.added}
                      </span>
                      <span className="hidden font-mono text-[10px] text-(--git-decoration-deleted) @min-[370px]/list:inline">
                        −{entry.removed}
                      </span>
                      <span className="text-[10px]" style={{ color }}>
                        {entry.status === 'type-changed' ? 'T' : entry.status[0]?.toUpperCase()}
                      </span>
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      className="can-hover:opacity-0 size-5 group-hover:opacity-100 focus-visible:opacity-100"
                      aria-label={'文件操作 ' + path}
                      onClick={(e) => context(e, entry)}
                    >
                      <Ellipsis />
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
          {summary}
          {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
        </div>
        {previewLayout && (
          <>
            <GraphSplitter
              vertical
              label="调整文件列表宽度"
              value={previewLayout.width}
              min={250}
              max={previewLayout.max}
              initial={previewLayout.initial}
              resize={previewLayout.resize}
            />
            <GraphFilePreview
              root={root}
              hash={view.hash}
              base={view.kind === 'compare' ? view.base : ''}
              entry={previewFile}
              open={() => {
                if (previewFile) open(previewFile, undefined, true);
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}

function GraphFilePreview({
  root,
  hash,
  base,
  entry,
  open,
}: {
  root: string;
  hash: string;
  base: string;
  entry: FileChange | undefined;
  open: () => void;
}) {
  const cache = useMemo(() => new CommitFileCache(root, hash, base), [root, hash, base]);
  const [preferences] = useDiffPreferences();
  const options = useMemo(() => ({ ...preferences, split: false }), [preferences]);
  return (
    <section aria-label="差异预览" data-graph-preview="" className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <div className="bg-muted/40 flex h-8 shrink-0 items-center gap-1.5 border-b px-2 text-xs">
        {entry && <FileTypeIcon path={entry.path} className="size-3.5 shrink-0" />}
        <h3 className="min-w-0 flex-1 truncate font-medium" title={entry?.path}>
          {entry?.path ?? '差异预览'}
        </h3>
        {entry && (
          <Button size="icon-xs" variant="ghost-muted" aria-label="打开完整文件差异" tooltip onClick={open}>
            <ArrowUpRight />
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {entry ? (
          <CommitDiffContent path={entry.path} oldPath={entry.oldPath} cache={cache} options={options} preview />
        ) : (
          <p className="text-muted-foreground flex h-full items-center justify-center p-2 text-xs">没有可预览的文件</p>
        )}
      </div>
    </section>
  );
}
