import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Check, ChevronDown, Filter, PanelLeftClose, Search } from 'lucide-react';
import type { FileChange } from '@/mygo';
import { cn } from '@/lib/class-names';
import { diffExtension, diffTreeRows, diffTreeWidth, toggleMember } from '@/chat/features/source-control/lib/combined-diff';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { fileName, fileParent } from '@/chat/features/files/lib/workspace-files';
import { visibleRowIndexes } from '@/chat/shared/lib/visible-rows';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { FileTypeIcon } from '../../files/components/file-type-icon';

const status: Record<string, string> = {
  added: 'A',
  deleted: 'D',
  modified: 'M',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'M',
};
const empty = new Set<string>();
const rowHeight = 24;
function storedSize(raw: unknown) {
  return { width: diffTreeWidth((raw as { width?: unknown } | null)?.width).width };
}

type TreeProps = {
  visible: boolean;
  root: string;
  entries: FileChange[];
  active: string;
  viewed: ReadonlySet<string>;
  close: () => void;
  navigate: (entry: FileChange) => void;
};

export function CombinedDiffTree({ visible, root, entries, viewed, active, close, navigate }: TreeProps) {
  const [query, filter] = useState('');
  const [includeViewed, setIncludeViewed] = useState(true);
  const [excluded, setExcluded] = useState(empty);
  const [collapsed, collapse] = useState(empty);
  const extensions = useMemo(() => Array.from(new Set(entries.map((e) => diffExtension(e.path)))).sort(), [entries]);
  const hidden = includeViewed ? empty : viewed;
  const rows = useMemo(
    () => (visible ? diffTreeRows(entries, query, excluded, hidden, collapsed) : []),
    [visible, entries, query, excluded, hidden, collapsed],
  );
  const list = useRef<HTMLDivElement>(null);
  const virtual = rows.length >= 50;
  const [viewport, setViewport] = useState({ top: 0, height: 640 });
  const [focused, setFocused] = useState<string | null>(null);
  const focusedIndex = useMemo(() => (focused ? rows.findIndex((row) => row.key === focused) : -1), [focused, rows]);
  const sync = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const top = Math.max(0, el.scrollTop - 4),
      height = el.clientHeight;
    setViewport((old) => (old.top === top && old.height === height ? old : { top, height }));
  }, []);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !virtual) return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    sync();
    return () => observer.disconnect();
  }, [sync, virtual, rows.length]);
  const indexes = virtual
    ? visibleRowIndexes(rows.length, rowHeight, viewport.top, viewport.height, focusedIndex, 10)
    : rows.map((_, i) => i);
  const panel = useRef<HTMLElement>(null);
  const [available, setAvailable] = useState(0);
  const [stored, save] = useSidebarPreferences('work.diff.file-tree-width', storedSize);
  const [dragWidth, setDragWidth] = useState<number>();
  const start = useRef<{ x: number; width: number } | null>(null);
  const { width, min, max } = diffTreeWidth(dragWidth ?? stored.width, available);
  useLayoutEffect(() => {
    const host = panel.current?.parentElement;
    if (!host) return;
    const update = () => setAvailable(host.clientWidth);
    const obs = new ResizeObserver(update);
    obs.observe(host);
    update();
    return () => obs.disconnect();
  }, [visible]);
  if (!visible) return null;
  function startDrag(e: DragEvent, path: string) {
    const separator = root.includes('\\') ? '\\' : '/';
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', root.replace(/[\\/]+$/, '') + separator + path.replaceAll('/', separator));
  }
  const saveWidth = (value: number) => {
    if (min !== max) save({ width: diffTreeWidth(value, available).width });
  };
  const changed = excluded.size > 0 || !includeViewed || query.trim().length > 0;
  const option =
    'hover:bg-accent hover:text-accent-foreground flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors';
  return (
    <aside
      ref={panel}
      data-combined-diff-tree=""
      className="bg-background relative flex min-h-0 shrink-0 flex-col overflow-hidden border-r"
      style={{ width }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5">
        <span className="text-muted-foreground text-[11px] font-semibold tracking-[0.05em] uppercase">文件</span>
        <Button variant="ghost" size="icon-xs" aria-label="折叠文件树" onClick={close}>
          <PanelLeftClose className="size-3.5" />
        </Button>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-b p-2">
        <label className="relative min-w-0 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            surface="plain"
            value={query}
            onChange={(e) => filter(e.target.value)}
            placeholder="搜索文件..."
            aria-label="搜索文件..."
            className="bg-background focus-visible:ring-ring h-8 w-full rounded-md border py-1 pr-2 pl-7 text-xs outline-none focus-visible:ring-1"
          />
        </label>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="搜索差异文件"
              className={cn(changed && 'border-foreground/30 text-foreground')}
            >
              <Filter className="size-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label="筛选差异文件" align="end" sideOffset={6} className="w-56 p-0">
            <div className="border-b px-3 py-2 text-xs font-semibold">文件扩展名</div>
            <div className="scrollbar-sleek max-h-60 overflow-auto py-1">
              {extensions.map((ext) => (
                <Button
                  variant="plain"
                  type="button"
                  key={ext}
                  className={option}
                  aria-pressed={!excluded.has(ext)}
                  onClick={() => setExcluded((prev) => toggleMember(prev, ext))}
                >
                  <Check className={cn('size-3.5 shrink-0', excluded.has(ext) && 'invisible')} />
                  <span className="min-w-0 truncate">{ext || '（无扩展名）'}</span>
                </Button>
              ))}
            </div>
            <div className="border-t py-1">
              <Button
                variant="plain"
                type="button"
                className={option}
                aria-pressed={includeViewed}
                onClick={() => setIncludeViewed((v) => !v)}
              >
                <Check className={cn('size-3.5', !includeViewed && 'invisible')} />
                已查看的文件
              </Button>
              {changed && (
                <Button
                  variant="plain"
                  type="button"
                  className={option}
                  onClick={() => {
                    filter('');
                    setIncludeViewed(true);
                    setExcluded(empty);
                  }}
                >
                  重置筛选条件
                </Button>
              )}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div ref={list} onScroll={virtual ? sync : undefined} className="scrollbar-sleek min-h-0 flex-1 overflow-auto py-1">
        {!rows.length && <div className="text-muted-foreground px-3 py-6 text-center text-xs">没有文件与当前筛选条件匹配</div>}
        <div className="relative" style={virtual ? { height: rows.length * rowHeight } : undefined}>
          {indexes.map((index) => {
            const row = rows[index]!;
            const position = virtual
              ? { position: 'absolute' as const, top: index * rowHeight, left: 0, height: rowHeight }
              : undefined;
            const focus = { onFocus: () => setFocused(row.key), onBlur: () => setFocused(null) };
            if (row.kind === 'folder') {
              return (
                <Button
                  variant="plain"
                  type="button"
                  key={row.key}
                  {...focus}
                  draggable
                  onDragStart={(e) => startDrag(e, row.key.slice(0, -1))}
                  style={{ ...position, paddingLeft: 8 + row.depth * 12 }}
                  className="text-muted-foreground hover:text-foreground hover:bg-accent/40 flex w-full items-center gap-1 py-1 pr-3 text-left text-xs"
                  onClick={() => collapse((prev) => toggleMember(prev, row.key))}
                  aria-expanded={!row.closed}
                >
                  <ChevronDown className={cn('size-3 shrink-0 transition-transform', row.closed && '-rotate-90')} />
                  <FileTypeIcon path={row.name} directory open={!row.closed} className="size-3 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{row.name}</span>
                  <span className="w-4 shrink-0 text-center text-[10px] font-bold tabular-nums">{row.count}</span>
                </Button>
              );
            }
            const { entry } = row;
            const color = 'var(--git-decoration-' + (entry.status === 'type-changed' ? 'modified' : entry.status) + ')';
            return (
              <Button
                variant="plain"
                type="button"
                key={row.key}
                data-diff-tree-path={entry.path}
                aria-current={active === entry.path ? 'location' : undefined}
                onClick={() => navigate(entry)}
                {...focus}
                draggable
                onDragStart={(e) => startDrag(e, entry.path)}
                style={{ ...position, paddingLeft: 20 + row.depth * 12 }}
                className={cn(
                  'hover:bg-accent/40 flex w-full min-w-0 items-center gap-1 py-1 pr-3 text-left text-xs',
                  active === entry.path && 'bg-accent/60',
                )}
              >
                <FileTypeIcon path={entry.path} className="size-3.5 shrink-0" style={{ color }} />
                <span className="min-w-0 flex-1 truncate" ref={titleOnOverflow(entry.path)}>
                  {fileName(entry.path)}
                  <span className="text-muted-foreground ml-1.5 text-[11px]">{fileParent(entry.path)}</span>
                </span>
                <span className="w-4 shrink-0 text-center text-[10px] font-bold" style={{ color }}>
                  {status[entry.status]}
                </span>
              </Button>
            );
          })}
        </div>
      </div>
      <div
        role="separator"
        tabIndex={0}
        aria-label="调整文件树大小"
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        className="group focus-visible:ring-ring absolute inset-y-0 right-0 z-30 w-1 cursor-col-resize touch-none outline-none focus-visible:ring-1"
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.stopPropagation();
          e.preventDefault();
          saveWidth(width + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 32 : 16));
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || min === max) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = { x: e.clientX, width };
        }}
        onPointerMove={(e) => {
          const s = start.current;
          if (s) setDragWidth(s.width + e.clientX - s.x);
        }}
        onPointerUp={(e) => {
          const s = start.current;
          if (s) saveWidth(s.width + e.clientX - s.x);
          start.current = null;
          setDragWidth(undefined);
        }}
        onLostPointerCapture={() => {
          start.current = null;
          setDragWidth(undefined);
        }}
      >
        <div className="group-hover:bg-ring/50 group-active:bg-ring group-focus-visible:bg-ring ml-auto h-full w-px" />
      </div>
    </aside>
  );
}
