import { Input } from '@/chat/ui/input';
import { shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import { Fragment, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Copy, FolderOpen, Kanban, ListFilter, Pin, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { Badge } from '@/chat/ui/badge';
import { BoardCardContent } from './workspace-board-card';
import { useBoardMotion } from '@/chat/features/workspace/lib/use-board-motion';
import { ContextMenu, copyTextToClipboard, type ContextMenuState } from '@/chat/shared/components/context-menu';
import { BoardSettings, WorktreeDialog, type BoardDialogAction } from '@/chat/features/workspace/components/workspace-board-dialog';
import {
  actionCards,
  columnWidth,
  dropOrder,
  emptySelection,
  matchesCard,
  pruneCards,
  removalIssue,
  removalPlan,
  selectCards,
  type BoardCard,
} from '@/chat/features/workspace/lib/workspace-board';
import { columnVisual } from './workspace-column-appearance';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { cn } from '@/lib/class-names';
import type { WorkspaceStatus } from '@/mygo';
import { worktreeCreationAnchor } from '@/chat/features/workspace/lib/worktree-creation';

const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
const additive = (event: { metaKey: boolean; ctrlKey: boolean }) =>
  isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
const filters = { all: '全部工作树', pinned: '已固定', dirty: '有更改', locked: '已锁定' } as const;
type Drop = { lane: WorkspaceStatus; index: number; manual: boolean };
type DragPreview = {
  card: BoardCard;
  items: BoardCard[];
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
};
type Gesture = { x: number; y: number; pointer: number; moved: boolean } & (
  | { kind: 'drag'; items: BoardCard[]; preview: DragPreview }
  | { kind: 'area'; base: ReturnType<typeof emptySelection> }
  | { kind: 'width'; width: number }
);

export function WorkspaceBoardPanel({ catalog, active }: { catalog: WorktreeCatalog; active: string }) {
  const { cards, preferences, close, save, loading, locked, activate, move, pin, data } = catalog;
  const { lanes, labels, pinned } = preferences;
  const surface = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const menuTarget = useRef<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = useState<BoardDialogAction | null>(null);
  const [selection, setSelection] = useState(emptySelection);
  const pruned = pruneCards(selection, cards);
  if (selection !== pruned) setSelection(pruned);
  const [drop, setDrop] = useState<Drop>();
  const [dragPreview, setDragPreview] = useState<DragPreview>();
  const dragGhost = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<{ left: number; top: number; width: number; height: number }>();
  const [previewWidth, setPreviewWidth] = useState<number>();
  const hasCards = cards.length > 0;
  const width = previewWidth ?? preferences.width;
  const gesture = useRef<Gesture | null>(null);
  const skipClick = useRef(false);
  const largeQuery = new TextEncoder().encode(query).length > 2048;
  const filtered = !!query.trim() || filter !== 'all';
  const visible = lanes.flatMap((lane) =>
    cards.filter(
      (card) =>
        card.status === lane &&
        !largeQuery &&
        matchesCard(card, query) &&
        (filter === 'all' || (filter === 'pinned' ? pinned.includes(card.id) : card[filter])),
    ),
  );
  const ids = visible.map((card) => card.id);
  const selected = visible.filter((card) => selection.ids.has(card.id));
  const landCards = useBoardMotion(
    surface,
    JSON.stringify([visible.map((card) => [card.id, card.status]), width, !!dragPreview, drop?.lane, drop?.index, drop?.manual]),
  );
  const cancelGesture = useCallback(() => {
    gesture.current = null;
    setArea(undefined);
    setDrop(undefined);
    setPreviewWidth(undefined);
    setDragPreview(undefined);
  }, []);
  const closeMenu = useCallback(() => {
    setMenu(null);
    menuTarget.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const board = surface.current;
    board?.querySelector('input')?.focus({ preventScroll: true });
    function outside(event: PointerEvent) {
      if (
        !(event.target instanceof Element) ||
        gesture.current ||
        board?.contains(event.target) ||
        event.target.closest(
          '[data-workspace-board-trigger], [role="menu"], [data-slot="popover-content"], [data-slot="select-content"], [role="alertdialog"], [role="dialog"], .app-sidebar-resize-handle',
        )
      )
        return;
      if (!document.querySelector('[data-worktree-dialog], [data-action-popover]')) close();
    }
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', cancelGesture);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', cancelGesture);
    };
  }, [cancelGesture, close]);
  useEffect(() => {
    const element = scroller.current;
    function scroll(event: WheelEvent) {
      if (!element || !event.shiftKey || !event.deltaY || event.deltaX) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY;
    }
    element?.addEventListener('wheel', scroll, { passive: false });
    return () => element?.removeEventListener('wheel', scroll);
  }, [hasCards]);
  function context(card: BoardCard, target: HTMLButtonElement, x: number, y: number) {
    menuTarget.current = target;
    const items = actionCards(visible, selection, card);
    if (!selection.ids.has(card.id) || selection.ids.size <= 1) setSelection(selectCards(selection, ids, card.id, 'replace'));
    const allPinned = items.every((row) => pinned.includes(row.id));
    const targets = removalPlan(items);
    const reason = removalIssue(targets, cards, catalog.block);
    setMenu({
      x,
      y,
      label: '工作树操作',
      items: [
        {
          id: 'open',
          label: '打开工作区',
          icon: <FolderOpen />,
          disabled: locked || items.length !== 1,
          onSelect: () => void activate(card),
        },
        { id: 'pin', label: allPinned ? '取消固定' : '固定工作树', icon: <Pin />, onSelect: () => pin(items, !allPinned) },
        {
          id: 'status',
          kind: 'submenu',
          label: items.length === 1 ? `状态：${labels[card.status]}` : `移动 ${items.length} 项到`,
          disabled: locked || loading,
          items: catalog.columns.map(({ id: lane, label }) => ({
            id: lane,
            label,
            disabled: items.every((item) => item.status === lane),
            onSelect: () => void move(items, lane),
          })),
        },
        {
          id: 'copy',
          label: '复制工作树路径',
          icon: <Copy />,
          onSelect: () => copyTextToClipboard(items.map((row) => row.path).join('\n')),
        },
        { id: 'divider', kind: 'separator' },
        {
          id: 'delete',
          label: items.length > 1 && targets.length ? `移除 ${targets.length} 个工作树…` : '移除工作树…',
          icon: <Trash2 />,
          destructive: true,
          disabled: locked || loading || !!reason,
          description: reason,
          onSelect: () => setDialog({ kind: 'remove', targets }),
        },
      ],
    });
  }
  function start(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || !(event.target instanceof Element) || dialog || menu) return;
    skipClick.current = false;
    const cardId = event.target.closest<HTMLElement>('[data-workspace-board-card-id]')?.dataset['workspaceBoardCardId'];
    const card = cardId ? visible.find((item) => item.id === cardId) : undefined;
    const origin = { x: event.clientX, y: event.clientY, pointer: event.pointerId, moved: false };
    if (event.target.closest('[role="separator"]')) {
      gesture.current = { ...origin, kind: 'width', width };
    } else if (card && !locked && !loading) {
      const rect = event.target.closest<HTMLElement>('[data-workspace-board-card-id]')!.getBoundingClientRect();
      const items = actionCards(visible, selection, card);
      gesture.current = {
        ...origin,
        kind: 'drag',
        items,
        preview: {
          card,
          items,
          x: event.clientX,
          y: event.clientY,
          offsetX: event.clientX - rect.left,
          offsetY: event.clientY - rect.top,
          width: rect.width,
          height: rect.height,
        },
      };
    } else if (event.target.closest('[data-workspace-board-lane-scroll]') && !event.target.closest('button')) {
      gesture.current = { ...origin, kind: 'area', base: additive(event) ? selection : emptySelection() };
    } else return;
    const handle = event.target.closest('button,[role="separator"]') ?? event.currentTarget;
    handle.setPointerCapture(event.pointerId);
  }
  function dropAt(x: number, y: number): Drop | undefined {
    const hit = document.elementFromPoint(x, y);
    const element = hit?.closest<HTMLElement>('[data-board-drop]');
    const lane = element?.dataset['boardDrop'];
    if (!element || !lane || !surface.current?.contains(element)) return;
    if (hit?.closest('[data-board-placeholder]') && drop?.lane === lane) return drop;
    const manual = lane !== 'pin';
    let index = 0;
    if (manual) {
      for (const card of element.querySelectorAll<HTMLElement>('[data-workspace-board-card-id]')) {
        const rect = card.getBoundingClientRect();
        if (y < rect.top + rect.height / 2) break;
        index++;
      }
    }
    return { lane, index, manual };
  }
  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const state = gesture.current;
    if (!state || event.pointerId !== state.pointer) return;
    const { clientX: x, clientY: y } = event;
    if (!state.moved && Math.hypot(x - state.x, y - state.y) < 4) return;
    state.moved = true;
    skipClick.current = true;
    if (state.kind === 'width') return setPreviewWidth(columnWidth(state.width + x - state.x));
    if (state.kind === 'drag') {
      setDragPreview({ ...state.preview, x, y });
      const scroll = scroller.current;
      if (scroll) {
        const rect = scroll.getBoundingClientRect();
        if (x > rect.right - 32) scroll.scrollLeft += 20;
        if (x < rect.left + 32) scroll.scrollLeft -= 20;
      }
      const target = dropAt(x, y);
      setDrop((previous) =>
        previous?.lane === target?.lane && previous?.index === target?.index && previous?.manual === target?.manual
          ? previous
          : target,
      );
      const lane = document
        .elementFromPoint(x, y)
        ?.closest('[data-board-drop]')
        ?.querySelector('[data-workspace-board-lane-scroll]');
      if (lane) {
        const rect = lane.getBoundingClientRect();
        if (y > rect.bottom - 40) lane.scrollTop += 16;
        else if (y < rect.top + 40) lane.scrollTop -= 16;
      }
      return;
    }
    const left = Math.min(state.x, x),
      top = Math.min(state.y, y),
      right = Math.max(state.x, x),
      bottom = Math.max(state.y, y);
    const origin = event.currentTarget.getBoundingClientRect();
    setArea({ left: left - origin.left, top: top - origin.top, width: right - left, height: bottom - top });
    const selectedIds = new Set(state.base.ids);
    let anchor = state.base.anchor;
    for (const el of event.currentTarget.querySelectorAll<HTMLElement>('[data-workspace-board-card-id]')) {
      const rect = el.getBoundingClientRect();
      const id = el.dataset['workspaceBoardCardId'];
      if (id && left < rect.right && right > rect.left && top < rect.bottom && bottom > rect.top) {
        selectedIds.add(id);
        anchor = id;
      }
    }
    setSelection({ ids: selectedIds, anchor });
  }
  function end(event: ReactPointerEvent<HTMLDivElement>) {
    const state = gesture.current;
    if (!state || event.pointerId !== state.pointer) return;
    const target = state.kind === 'drag' && state.moved ? dropAt(event.clientX, event.clientY) : undefined;
    if (state.kind === 'drag' && state.moved && dragGhost.current)
      landCards(
        state.items.map((item) => item.id),
        dragGhost.current.getBoundingClientRect(),
      );
    cancelGesture();
    if (state.kind === 'area' && !state.moved) setSelection(emptySelection());
    if (!state.moved) return;
    if (state.kind === 'width') save({ width: columnWidth(state.width + event.clientX - state.x) });
    if (state.kind === 'drag') {
      if (
        loading ||
        locked ||
        !state.items.every((item) =>
          visible.some(
            (row) =>
              row.id === item.id &&
              row.removalKey === item.removalKey &&
              row.status === item.status &&
              row.repository.path === item.repository.path,
          ),
        )
      )
        return;
      if (!target) return;
      if (target.lane === 'pin') pin(state.items, true);
      else
        void move(
          state.items,
          target.lane,
          target.manual ? dropOrder(cards, visible, state.items, target.lane, target.index, preferences.order) : undefined,
        );
    }
  }
  return (
    <div
      ref={surface}
      id="workspace-board"
      role="dialog"
      aria-label="工作区看板"
      data-workspace-board=""
      className="text-foreground absolute inset-0 z-30 flex min-w-0 flex-col overflow-hidden border-l border-(--worktree-sidebar-border) bg-(--worktree-sidebar) select-none"
      onKeyDown={(event) => {
        if (
          !dialog &&
          !menu &&
          event.currentTarget.contains(event.target as Node) &&
          shortcutAction(event.nativeEvent) === 'workspace-board'
        ) {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (
          event.key !== 'Escape' ||
          event.nativeEvent.isComposing ||
          event.defaultPrevented ||
          dialog ||
          menu ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (gesture.current) cancelGesture();
        else if (query && event.target instanceof HTMLInputElement) setQuery('');
        else if (selection.ids.size && !(event.target instanceof HTMLInputElement)) setSelection(emptySelection());
        else close();
      }}
    >
      <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-(--work-divider) px-5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="bg-background text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-lg border border-(--work-divider)">
            <Kanban className="size-4" />
          </span>
          <div className="flex flex-col gap-0.5">
            <h2 className="flex shrink-0 items-center gap-2 text-sm font-semibold">
              工作区看板
              {selected.length > 1 ? <Badge>已选 {selected.length} 项</Badge> : null}
            </h2>
            <span className="text-muted-foreground text-[11px]">
              {cards.length} 个工作树 · {new Set(cards.map((card) => card.repository.path)).size} 个仓库
            </span>
          </div>
        </div>
        <div className="relative ml-auto flex max-w-72 min-w-32 flex-1 items-center">
          <Search className="text-muted-foreground pointer-events-none absolute left-2 size-3.5" />
          <Input
            surface="plain"
            className={cn(
              'bg-background focus-visible:ring-ring h-7 w-full min-w-0 rounded-md border border-(--worktree-sidebar-border) pl-7 text-xs outline-none focus-visible:ring-1',
              query ? 'pr-20' : 'pr-2',
            )}
            aria-label="搜索工作树"
            placeholder="搜索工作树…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <div className="text-muted-foreground absolute right-1 flex items-center text-[10px] tabular-nums">
              <span role="status">{largeQuery ? '内容过长' : `${visible.length} / ${cards.length}`}</span>
              <Button size="icon-xs" variant="ghost" aria-label="清空搜索" onClick={() => setQuery('')}>
                <X />
              </Button>
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="刷新工作树"
            disabled={loading || catalog.writing}
            onClick={catalog.refresh}
          >
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
          </Button>
          <Popover>
            <PopoverTrigger asChild>
              <Button size="icon-xs" variant={filter === 'all' ? 'ghost-muted' : 'secondary'} aria-label="筛选工作树">
                <ListFilter />
              </Button>
            </PopoverTrigger>
            <PopoverContent tone="menu" align="end" aria-label="筛选工作树" className="flex w-40 flex-col items-stretch gap-0.5">
              {(Object.keys(filters) as (keyof typeof filters)[]).map((id) => (
                <Button
                  key={id}
                  size="xs"
                  className="justify-start"
                  variant={filter === id ? 'secondary' : 'ghost'}
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                >
                  {filters[id]}
                </Button>
              ))}
            </PopoverContent>
          </Popover>
          <BoardSettings catalog={catalog} />
          <Button size="icon-xs" variant="ghost-muted" aria-label="关闭工作区看板" onClick={close}>
            <X />
          </Button>
        </div>
      </header>
      {data?.failures.length || data?.boards.some((board) => board.truncated) ? (
        <div role="status" className="text-muted-foreground max-h-20 overflow-auto px-4 pt-2 text-xs">
          {data.failures.map((text) => (
            <p key={text}>{text}</p>
          ))}
          {data.boards.some((board) => board.truncated) ? '仅显示每个仓库前 200 个工作树。' : null}
        </div>
      ) : null}
      <div
        className={cn(
          'relative flex min-h-0 flex-1 touch-none flex-col overflow-hidden px-5 pt-4 pb-3',
          dragPreview && 'cursor-grabbing',
        )}
        onPointerDown={start}
        onPointerMove={drag}
        onPointerUp={end}
        onPointerCancel={cancelGesture}
        onLostPointerCapture={cancelGesture}
      >
        {area ? <div className="border-ring bg-ring/15 pointer-events-none absolute z-20 border" style={area} /> : null}
        <div
          data-board-drop="pin"
          className={cn(
            'text-muted-foreground mb-4 flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-dashed border-(--worktree-sidebar-border) px-3 text-xs transition-colors duration-150 motion-reduce:transition-none',
            dragPreview && 'bg-background/60',
            drop?.lane === 'pin' && 'bg-accent border-ring text-foreground',
          )}
        >
          <Pin className="size-3.5" />
          <span className="font-medium">固定工作树</span>
          <Badge>{cards.filter((card) => pinned.includes(card.id)).length}</Badge>
          <span className="ml-auto truncate text-[11px]">{dragPreview ? '拖到此处固定，保留当前状态' : '拖动卡片切换状态'}</span>
        </div>
        {!cards.length ? (
          <div className="text-muted-foreground m-auto text-xs" role="status">
            {loading ? '正在读取工作树…' : '打开本地 Git 仓库以使用工作区看板'}
          </div>
        ) : (
          <div ref={scroller} className="flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden pb-1">
            {catalog.columns.map((column) => {
              const lane = column.id;
              const { icon: Icon, color } = columnVisual(column);
              const rows = visible.filter((card) => card.status === lane);
              const insert = drop?.lane === lane ? (drop.manual ? drop.index : rows.length) : -1;
              const total = cards.filter((card) => card.status === lane).length;
              const add = (event: React.MouseEvent<HTMLButtonElement>) =>
                setDialog({ kind: 'create', status: lane, anchor: worktreeCreationAnchor(event.currentTarget) });
              const title = `在“${labels[lane]}”新建工作树`;
              const placeholder =
                dragPreview && insert >= 0 ? (
                  <div
                    data-board-placeholder=""
                    className="border-ring/60 bg-accent/60 text-muted-foreground flex shrink-0 items-center justify-center rounded-lg border border-dashed text-[11px]"
                    style={{ height: dragPreview.height }}
                  >
                    放置到{labels[lane]}
                    {dragPreview.items.length > 1 ? ` · ${dragPreview.items.length} 项` : ''}
                  </div>
                ) : null;
              return (
                <section
                  key={lane}
                  style={{
                    width,
                    flexGrow: 1,
                  }}
                  data-board-drop={lane}
                  data-workspace-status={lane}
                  aria-label={labels[lane]}
                  className={cn(
                    'group/lane bg-background/35 relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden rounded-xl border border-(--work-divider) transition-colors duration-150 motion-reduce:transition-none',
                    drop?.lane === lane && 'bg-accent/50 border-ring/60',
                  )}
                >
                  <div
                    role="separator"
                    aria-label="调整看板列宽"
                    aria-orientation="vertical"
                    aria-valuemin={220}
                    aria-valuemax={520}
                    aria-valuenow={width}
                    tabIndex={0}
                    className="hover:bg-ring/30 focus-visible:ring-ring absolute top-0 right-0 h-9 w-2 cursor-col-resize outline-none focus-visible:ring-1"
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                        event.preventDefault();
                        save({ width: width + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 40 : 20) });
                      }
                    }}
                  />
                  <div className="flex h-12 shrink-0 items-center gap-2.5 pr-3 pl-3.5">
                    <span style={{ color }}>
                      <Icon className="size-3.5 shrink-0" />
                    </span>
                    <span className="truncate text-xs font-semibold">{labels[lane]}</span>
                    <Badge className="shrink-0 tabular-nums">
                      {filtered && total ? `${rows.length} / ${total}` : rows.length}
                    </Badge>
                    <Button
                      className="ml-auto"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={title}
                      tooltip={title}
                      disabled={locked || loading}
                      onClick={add}
                    >
                      <Plus />
                    </Button>
                  </div>
                  <div
                    data-workspace-board-lane-scroll=""
                    className="flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto px-2.5 pb-2.5"
                  >
                    {!rows.length && !placeholder ? (
                      <div className="border-border/60 text-muted-foreground flex min-h-28 shrink-0 flex-col items-center justify-center gap-2 rounded-lg border border-dashed text-[11px]">
                        <Icon className="size-5 opacity-40" />
                        {filtered && total ? '没有匹配的工作树' : '暂无工作树'}
                        {!filtered ? <span className="opacity-70">拖到此处，或点击 + 新建</span> : null}
                      </div>
                    ) : null}
                    {rows.map((card, index) => {
                      const isActive = card.registeredPath === active;
                      const isSelected = selection.ids.has(card.id);
                      const marker = pinned.includes(card.id);
                      const dragging = dragPreview?.items.some((item) => item.id === card.id);
                      return (
                        <Fragment key={card.id}>
                          {index === insert ? placeholder : null}
                          <Button
                            variant="plain"
                            type="button"
                            data-workspace-board-card-id={card.id}
                            data-workspace-board-card-selected={isSelected}
                            data-dragging={dragging || undefined}
                            aria-pressed={isSelected}
                            aria-current={isActive ? 'page' : undefined}
                            title={card.path}
                            className={cn(
                              'bg-background hover:border-muted-foreground/35 focus-visible:ring-ring flex h-auto w-full cursor-grab flex-col items-stretch gap-3 rounded-lg border border-(--work-divider) p-3 text-left shadow-xs transition-[border-color,box-shadow,opacity] duration-150 outline-none hover:shadow-sm focus-visible:ring-1 motion-reduce:transition-none',
                              isActive && 'border-ring/50 bg-(--work-active)',
                              isSelected && 'border-ring ring-ring/30 ring-1',
                              dragging && 'cursor-grabbing border-dashed opacity-30',
                            )}
                            onClick={(event) => {
                              if (skipClick.current && event.detail) return;
                              const intent = event.shiftKey ? 'range' : additive(event) ? 'toggle' : 'replace';
                              setSelection(selectCards(selection, ids, card.id, intent));
                              if (intent === 'replace') void activate(card);
                            }}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              context(card, event.currentTarget, event.clientX, event.clientY);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                                event.preventDefault();
                                const r = event.currentTarget.getBoundingClientRect();
                                context(card, event.currentTarget, r.left + 10, r.bottom);
                              }
                            }}
                          >
                            <BoardCardContent card={card} pinned={marker} />
                          </Button>
                        </Fragment>
                      );
                    })}
                    {insert === rows.length ? placeholder : null}
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      className="h-8 w-full opacity-0 group-focus-within/lane:opacity-100 group-hover/lane:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100"
                      tooltip
                      aria-label={title}
                      disabled={locked || loading}
                      onClick={add}
                    >
                      <Plus />
                      新建工作树
                    </Button>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
      {dragPreview
        ? createPortal(
            <div
              ref={dragGhost}
              aria-hidden="true"
              data-workspace-board-drag-preview=""
              className="pointer-events-none fixed top-0 left-0 z-50"
              style={{
                width: dragPreview.width,
                transform: `translate3d(${dragPreview.x - dragPreview.offsetX}px, ${dragPreview.y - dragPreview.offsetY}px, 0)`,
              }}
            >
              <div className="bg-background text-foreground border-ring/50 animate-in fade-in zoom-in-95 flex rotate-1 flex-col gap-3 rounded-lg border p-3 shadow-xl duration-150 motion-reduce:rotate-0 motion-reduce:animate-none">
                <BoardCardContent card={dragPreview.card} pinned={pinned.includes(dragPreview.card.id)} />
                {dragPreview.items.length > 1 ? (
                  <Badge className="absolute -top-2 -right-2">{dragPreview.items.length} 项</Badge>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
      {menu ? <ContextMenu menu={menu} onClose={closeMenu} /> : null}
      {dialog ? <WorktreeDialog catalog={catalog} action={dialog} active={active} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
