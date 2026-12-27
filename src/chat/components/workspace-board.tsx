import { Input } from '@/chat/ui/input';
import { shortcutAction } from '@/chat/lib/keyboard-bindings';
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Copy, FolderOpen, GitBranch, Home, ListFilter, Lock, Pin, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { ContextMenu, copyTextToClipboard, type ContextMenuState } from '@/chat/components/context-menu';
import { BoardSettings, WorktreeDialog, type BoardDialogAction } from '@/chat/components/workspace-board-dialog';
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
} from '@/chat/lib/workspace-board';
import { columnVisual } from './workspace-column-appearance';
import type { WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { cn } from '@/lib/class-names';
import type { WorkspaceStatus } from '@/mygo';

const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
const additive = (event: { metaKey: boolean; ctrlKey: boolean }) =>
  isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
const filters = { all: '全部工作树', pinned: '已固定', dirty: '有更改', locked: '已锁定' } as const;
type Drop = { lane: WorkspaceStatus; index: number; manual: boolean };
type Gesture = { x: number; y: number; pointer: number; moved: boolean } & (
  | { kind: 'drag'; items: BoardCard[] }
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
  const cancelGesture = useCallback(() => {
    gesture.current = null;
    setArea(undefined);
    setDrop(undefined);
    setPreviewWidth(undefined);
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
      if (!document.querySelector('[data-worktree-dialog]')) close();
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
      gesture.current = { ...origin, kind: 'drag', items: actionCards(visible, selection, card) };
    } else if (event.target.closest('[data-workspace-board-lane-scroll]') && !event.target.closest('button')) {
      gesture.current = { ...origin, kind: 'area', base: additive(event) ? selection : emptySelection() };
    } else return;
    const handle = event.target.closest('button,[role="separator"]') ?? event.currentTarget;
    handle.setPointerCapture(event.pointerId);
  }
  function dropAt(x: number, y: number, items: BoardCard[]): Drop | undefined {
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-board-drop]');
    const lane = element?.dataset['boardDrop'];
    if (!element || !lane || !surface.current?.contains(element)) return;
    const manual = lane !== 'pin' && (preferences.order.length > 0 || items.every((item) => item.status === lane));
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
      const scroll = scroller.current;
      if (scroll) {
        const rect = scroll.getBoundingClientRect();
        if (x > rect.right - 32) scroll.scrollLeft += 20;
        if (x < rect.left + 32) scroll.scrollLeft -= 20;
      }
      setDrop(dropAt(x, y, state.items));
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
      const target = dropAt(event.clientX, event.clientY, state.items);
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
      role="dialog"
      aria-label="工作区看板"
      data-workspace-board=""
      className="text-foreground absolute inset-x-0 top-(--app-header-height) bottom-0 z-30 flex max-w-[1294px] min-w-0 flex-col overflow-hidden border-r border-(--worktree-sidebar-border) bg-(--worktree-sidebar) select-none"
      onKeyDown={(event) => {
        if (!dialog && !menu && event.currentTarget.contains(event.target as Node) && shortcutAction(event.nativeEvent) === 'workspace-board') {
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
      <header className="flex min-w-0 shrink-0 items-center gap-2 border-b border-(--work-divider) px-3 py-2">
        <h2 className="flex shrink-0 items-center gap-2 text-sm font-semibold">
          工作区看板
          {selected.length > 1 ? (
            <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-[10px] font-medium">
              已选 {selected.length} 项
            </span>
          ) : null}
        </h2>
        <div className="relative flex max-w-xs min-w-0 flex-1 items-center">
          <Search className="text-muted-foreground pointer-events-none absolute left-2 size-3.5" />
          <Input surface="plain"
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
        <div className="ml-auto flex items-center gap-1">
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
        className="relative flex min-h-0 flex-1 touch-none flex-col overflow-hidden p-3"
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
            'text-muted-foreground bg-background/45 mb-3 flex h-8 shrink-0 items-center gap-2 rounded-md border border-dashed border-(--worktree-sidebar-border) px-3 text-xs',
            drop?.lane === 'pin' && 'bg-accent ring-ring ring-1',
          )}
        >
          <Pin className="size-3.5" />
          <span className="font-medium">已固定</span>
          <span className="truncate">拖到此处固定，不改变状态。</span>
        </div>
        {!cards.length ? (
          <div className="text-muted-foreground m-auto text-xs" role="status">
            {loading ? '正在读取工作树…' : '打开本地 Git 仓库以使用工作区看板'}
          </div>
        ) : (
          <div ref={scroller} className="flex min-h-0 flex-1 gap-2 overflow-x-auto overflow-y-hidden">
            {catalog.columns.map((column) => {
              const lane = column.id;
              const { icon: Icon, color } = columnVisual(column);
              const insert = drop?.lane === lane && drop.manual ? drop.index : -1;
              const rows = visible.filter((card) => card.status === lane);
              const total = cards.filter((card) => card.status === lane).length;
              const add = () => setDialog({ kind: 'create', status: lane });
              const title = `在“${labels[lane]}”新建工作树`;
              return (
                <section
                  key={lane}
                  style={{
                    width,
                    borderTopColor: `color-mix(in srgb, ${color} ${column.color === 'neutral' ? 45 : 70}%, transparent)`,
                    backgroundColor:
                      drop?.lane === lane
                        ? undefined
                        : column.color === 'neutral'
                          ? 'color-mix(in srgb, var(--background) 55%, transparent)'
                          : `color-mix(in srgb, ${color} 4%, transparent)`,
                  }}
                  data-board-drop={lane}
                  data-workspace-status={lane}
                  aria-label={labels[lane]}
                  className={cn(
                    'group/lane relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden rounded-lg border-t-2 transition-colors',
                    drop?.lane === lane && 'bg-accent/70 ring-ring ring-2 ring-inset',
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
                  <div className="flex h-9 shrink-0 items-center gap-2 pr-2 pl-3">
                    <span style={{ color }}>
                      <Icon className="size-3.5 shrink-0" />
                    </span>
                    <span className="truncate text-xs font-semibold">{labels[lane]}</span>
                    <span className="text-muted-foreground shrink-0 text-[11px] leading-none font-medium tabular-nums">
                      {filtered && total ? `${rows.length} / ${total}` : rows.length}
                    </span>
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
                    className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1 pb-2"
                  >
                    {!rows.length ? (
                      <div className="border-border/70 text-muted-foreground flex h-20 items-center justify-center rounded-md border border-dashed text-[11px]">
                        {filtered && total ? '无匹配项' : '空'}
                      </div>
                    ) : null}
                    {rows.map((card, index) => {
                      const isActive = card.registeredPath === active;
                      const isSelected = selection.ids.has(card.id);
                      const marker = pinned.includes(card.id);
                      return (
                        <Button variant="plain"
                          key={card.id}
                          type="button"
                          data-workspace-board-card-id={card.id}
                          data-workspace-board-card-selected={isSelected}
                          aria-pressed={isSelected}
                          aria-current={isActive ? 'page' : undefined}
                          title={card.path}
                          className={cn(
                            'bg-background/80 hover:bg-background focus-visible:ring-ring mb-1 flex w-full cursor-pointer flex-col gap-1 rounded-md px-2 py-2 text-left outline-none hover:ring-1 hover:ring-ring/30 focus-visible:ring-1',
                            isActive && 'bg-(--work-active)',
                            isSelected && 'ring-ring ring-1',
                            index === insert &&
                              'before:bg-primary relative before:absolute before:inset-x-0 before:-top-1 before:h-0.5 before:rounded-full',
                            index === rows.length - 1 &&
                              insert === rows.length &&
                              'after:bg-primary relative after:absolute after:inset-x-0 after:-bottom-1 after:h-0.5 after:rounded-full',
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
                          <span className="flex w-full items-center gap-1.5">
                            <span className="truncate text-[13px] leading-4 font-medium">{card.name}</span>
                            {card.primary ? <Home className="text-muted-foreground size-3" /> : null}
                            {card.locked ? <Lock aria-label="已锁定" className="size-3" /> : null}
                            {marker ? <Pin aria-label="已固定" className="ml-auto size-3" /> : null}
                          </span>
                          <span className="text-muted-foreground flex w-full items-center gap-1 text-[11px]">
                            <GitBranch className="size-3 shrink-0" />
                            <span className="truncate">{card.repository.name}</span>
                            {card.detached ? ' · 分离头指针' : null}
                            {card.dirty ? <span className="ml-auto">有更改</span> : null}
                          </span>
                        </Button>
                      );
                    })}
                    <Button
                      variant="secondary"
                      size="xs"
                      className="mt-2 h-7 w-full opacity-0 group-focus-within/lane:opacity-100 group-hover/lane:opacity-100"
                      tooltip
                      aria-label={title}
                      disabled={locked || loading}
                      onClick={add}
                    >
                      <Plus />
                    </Button>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
      {menu ? <ContextMenu menu={menu} onClose={closeMenu} /> : null}
      {dialog ? <WorktreeDialog catalog={catalog} action={dialog} active={active} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}
