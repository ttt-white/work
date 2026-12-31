import { pluginTaskStatus } from '../plugins/workspace/plugin-panes';
import { FileTypeIcon } from '../features/files/components/file-type-icon';
import { retryableDialog, retryableLazy } from '../shared/components/retryable-lazy';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { SplitHandle, dividerRect, gridPosition } from '../shared/components/split-handle';
import { QuickCommandDialog, QuickCommandPopover, useProjectQuickCommands } from '../features/composer/components/quick-commands';
import { ChatPaneMenu } from '../features/chat/components/chat-pane-header';
import {
  gridPlacements,
  movePane,
  resizeGrid,
  splitOptions,
  splitPane,
  visiblePanes,
  type PaneRect,
} from '@/chat/shared/lib/pane-grid';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { Folder, LocateFixed, MessageSquarePlus, Play, PanelsTopLeft } from 'lucide-react';
import { hasFileDrag, readFileDrag } from '@/chat/features/workspace/lib/workspace-drag';
import {
  fileName,
  fileNameError,
  fileParent,
  fileScopeOf,
  isMarkdown,
  joinFile,
} from '@/chat/features/files/lib/workspace-files';
import { openKeyboardContextMenu } from '@/chat/shared/lib/keyboard-context-menu';
import { AppService } from '@/mygo';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { isMyGo } from 'mygo-runtime';
import * as ContextMenuPrimitive from '@/chat/ui/context-menu';
import {
  Bot,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bell,
  ChevronRight,
  Columns2,
  Copy,
  CopyX,
  Ellipsis,
  ExternalLink,
  Eye,
  FileDiff,
  GitGraph,
  FileText,
  ListX,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Rows2,
  SquareArrowOutUpRight,
  SquareTerminal,
  Sun,
  X,
} from 'lucide-react';
import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { ChatActivityMark } from '@/chat/features/chat/components/chat-activity-mark';
import { ChatPane } from '@/chat/features/chat/components/chat-pane';
import { RecentTabSwitcher, focusTabContent } from '@/chat/features/workspace/components/recent-tab-switcher';
import { focusPaneComposer } from '@/chat/features/composer/lib/focus-pane-composer';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverAnchor } from '@/chat/ui/popover';
import {
  BoundChat,
  PaneScope,
  chatActivity,
  groupWindowMoveBlockReason,
  isDirtyFileTab,
  terminalResumeSource,
  tabTitle,
  useShell,
  type FileTabState,
  type WorkbenchGroup,
  type WorkbenchTab,
} from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { IS_MAC, shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import {
  listenForWorkbenchKeys,
  shortcutCovered,
  terminalOwnsShortcut,
  workbenchShortcut,
  workbenchShortcutTargetAllows,
} from '@/chat/shared/lib/workbench-shortcuts';
import { requestMarkdown } from '../features/markdown/components/markdown-commands';
import { cn } from '@/lib/class-names';

const WorkbenchCloseDialogs = retryableDialog('关闭窗格', () => import('./workbench-close'));
const PluginTaskPane = retryableLazy('插件任务', () => import('../plugins/workspace/task-pane'));
const SplitPaneLanding = retryableLazy('拆分面板', async () => ({
  default: (await import('../features/workspace/components/split-pane-landing')).SplitPaneLanding,
}));
const TerminalPane = retryableLazy('终端', async () => ({
  default: (await import('../features/terminal/components/terminal-pane')).TerminalPane,
}));
const GitReviewPane = retryableLazy('Git 审查', async () => ({
  default: (await import('../features/source-control/components/git-review-pane')).GitReviewPane,
}));
const NewTabMenu = retryableLazy('新标签菜单', () => import('../features/workspace/components/new-tab-menu'));
const FilePane = retryableLazy('文件', () => import('../features/files/components/file-pane'));

const QuickOpen = retryableDialog(
  '转到文件',
  () => import('../features/files/components/quick-open'),
  ({ close }) => close(),
);
const NARROW_QUERY = '(max-width: 760px)';
const RENAME_TAB_EVENT = 'work:rename-tab';

function subscribeNarrow(onChange: () => void): () => void {
  const media = window.matchMedia(NARROW_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function useIsNarrowViewport(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}

type DragInfo = {
  tabId: string;
  sourceGroupId: string;
  title: string;
  kind: WorkbenchTab['kind'] | 'plugin-task';
  agent: AgentId | null;
};

type DropMode = 'end' | 'split-left' | 'split-right' | 'split-top' | 'split-bottom';

type DragState = DragInfo & {
  x: number;
  y: number;
  targetGroupId: string | null;
  mode: DropMode | null;
};

type DropTarget = Pick<DragState, 'targetGroupId' | 'mode'>;

type WorkbenchDnd = {
  drag: DragState | null;
  startDrag: (event: ReactPointerEvent<HTMLElement>, info: DragInfo) => void;
};

const EMPTY_DROP_TARGET: DropTarget = { targetGroupId: null, mode: null };

const WorkbenchDragContext = createContext<WorkbenchDnd | null>(null);

function useWorkbenchDnd(): WorkbenchDnd {
  const value = useContext(WorkbenchDragContext);
  if (!value) throw new Error('Workbench drag context is missing');
  return value;
}

function locateDropTarget(x: number, y: number, info: DragInfo): DropTarget {
  const element = document.elementFromPoint(x, y);
  if (!element) return EMPTY_DROP_TARGET;
  const pane = element.closest<HTMLElement>('[data-tab-group-id]');
  if (!pane) return EMPTY_DROP_TARGET;
  const targetGroupId = pane.dataset['tabGroupId'] ?? null;
  if (!targetGroupId) return EMPTY_DROP_TARGET;
  const slot = element.closest<HTMLElement>('[data-tab-id]');
  if (slot && pane.contains(slot)) {
    return targetGroupId === info.sourceGroupId ? EMPTY_DROP_TARGET : { targetGroupId, mode: 'end' };
  }
  const body = element.closest<HTMLElement>('[data-tab-group-body-id]');
  if (body) {
    const rect = body.getBoundingClientRect();
    const edgeX = Math.min(120, rect.width * 0.28);
    const edgeY = Math.min(90, rect.height * 0.28);
    const centeredHorizontally = x > rect.left + rect.width * 0.2 && x < rect.right - rect.width * 0.2;
    const centeredVertically = y > rect.top + rect.height * 0.2 && y < rect.bottom - rect.height * 0.2;
    if (rect.height > 180 && y < rect.top + edgeY && centeredHorizontally) {
      return { targetGroupId, mode: 'split-top' };
    }
    if (rect.height > 180 && y > rect.bottom - edgeY && centeredHorizontally) {
      return { targetGroupId, mode: 'split-bottom' };
    }
    if (rect.width > 180 && x < rect.left + edgeX && centeredVertically) {
      return { targetGroupId, mode: 'split-left' };
    }
    if (rect.width > 180 && x > rect.right - edgeX && centeredVertically) {
      return { targetGroupId, mode: 'split-right' };
    }
    return targetGroupId === info.sourceGroupId ? EMPTY_DROP_TARGET : { targetGroupId, mode: 'end' };
  }
  if (targetGroupId !== info.sourceGroupId && element.closest('[data-tab-group-strip-id]')) {
    return { targetGroupId, mode: 'end' };
  }
  return EMPTY_DROP_TARGET;
}

const dropEdges = {
  'split-top': ['column', 'before'],
  'split-bottom': ['column', 'after'],
  'split-left': ['row', 'before'],
  'split-right': ['row', 'after'],
} as const;

function paneStyle({ x, y, width, height }: PaneRect) {
  return { left: x + '%', top: y + '%', width: width + '%', height: height + '%' };
}

// Preview the actual destination, including full-grid swaps and unequal rows.
function PaneDropPreview({ drag }: { drag: DragState }) {
  const { shell } = useShell();
  const { targetGroupId: target, sourceGroupId: source, mode } = drag;
  if (!target || !mode) return null;
  let grid = shell.grid;
  let id = target;
  if (mode !== 'end') {
    const [direction, side] = dropEdges[mode];
    if (source === target) {
      if ((shell.paneGroups.get(source)?.group.tabs.length ?? 0) < 2) return null;
      id = 'drop-preview';
      grid = splitPane(grid, target, id, direction, side);
    } else {
      id = source;
      grid = movePane(grid, source, target, direction, side);
    }
  }
  const rect = gridPlacements(grid).panes.find((pane) => pane.id === id);
  return rect ? <div className="workbench-drop-preview" style={paneStyle(rect)} aria-hidden="true" /> : null;
}

function copyTabReference(tab: WorkbenchTab, notify: (text: string) => void) {
  const lines = [`orcaTabId: ${tab.id}`, `tabKind: ${tab.kind === 'file' ? 'editor' : tab.kind}`];
  if (tab.kind === 'file' && tab.path) lines.push(`filePath: ${tab.projectPath.replace(/\/$/, '')}/${tab.path}`);
  if (tab.kind === 'terminal' && tab.command) lines.push(`command: ${tab.command}`);
  if (!navigator.clipboard) {
    notify('无法复制标签页 ID');
    return;
  }
  void navigator.clipboard.writeText(lines.join('\n')).then(
    () => notify('已复制标签页 ID'),
    () => notify('无法复制标签页 ID'),
  );
}

function copyFilePath(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => {});
}

function RightPanelGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="3.5" width="13" height="9" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M12.3 3.5H10V12.5H12.3A2.2 2.2 0 0 0 14.5 10.3V5.7A2.2 2.2 0 0 0 12.3 3.5Z" fill="currentColor" />
    </svg>
  );
}

function canRenameFile(tab: FileTabState) {
  return (
    isMyGo() &&
    !!tab.path &&
    !tab.gitView &&
    !tab.sessionLog &&
    !tab.readOnly &&
    !tab.diskChange &&
    tab.status === 'ready' &&
    !tab.moving &&
    !tab.saving &&
    !tab.reloading
  );
}

function PaneTitle({ group, tab }: { group: WorkbenchGroup; tab: WorkbenchTab }) {
  const { shell, actions } = useShell();
  const dnd = useWorkbenchDnd();
  const title = tabTitle(tab);
  const [rename, setRename] = useState<{
    initial: string;
    value: string;
    file?: { path: string; version: Promise<string> };
  } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const tabRef = useRef<HTMLDivElement>(null);
  const renameAfterMenu = useRef(false);
  const renameResolved = useRef(false);
  const editing = rename !== null;
  const focusRenameInput = useCallback(
    (input: HTMLInputElement | null) => {
      if (!input) return;
      const frame = requestAnimationFrame(() => {
        input.focus();
        const dot = input.value.lastIndexOf('.');
        if (tab.kind === 'file' && dot > 0) input.setSelectionRange(0, dot);
        else input.select();
      });
      return () => cancelAnimationFrame(frame);
    },
    [tab.kind],
  );
  const beginRename = useCallback(() => {
    renameResolved.current = false;
    if (tab.kind === 'file') {
      if (!canRenameFile(tab)) return;
      actions.activateTab(group.id, tab.id);
      const { path, projectPath } = tab;
      const initial = fileName(path);
      // Capture the file version when editing starts, not when Enter is pressed.
      const version = AppService.listWorkspaceDirectory(projectPath, fileParent(path)).then(
        (items) => items.find((row) => row.path === path && !row.symlink && !row.directory)?.version ?? '',
        () => '',
      );
      setRename({ initial, value: initial, file: { path, version } });
      return;
    }
    setRename({ initial: title, value: title });
  }, [actions, group.id, tab, title]);

  useEffect(() => {
    const element = tabRef.current;
    if (!element || editing) return;
    element.addEventListener(RENAME_TAB_EVENT, beginRename);
    return () => element.removeEventListener(RENAME_TAB_EVENT, beginRename);
  }, [beginRename, editing]);
  const finishRename = (save: boolean) => {
    if (renameResolved.current) return;
    renameResolved.current = true;
    setRename(null);
    if (!save || !rename || rename.initial === rename.value) return;
    const name = rename.value.trim();
    if (tab.kind !== 'file') {
      if (name !== rename.initial.trim()) actions.setTabTitle(group.id, tab.id, rename.value);
      return;
    }
    if (!name || name === rename.initial || !rename.file) return;
    const invalid = fileNameError(name);
    if (invalid) return actions.notifyToast(invalid);
    const { path, version } = rename.file;
    const scope = fileScopeOf(shell.workspace);
    void version
      .then((expected) => {
        if (!expected || tab.path !== path || !canRenameFile(tab) || tab.projectPath !== scope.path)
          throw new Error('文件状态已变更，请重新打开后再试');
        return actions.editWorkspaceItem(scope, {
          kind: 'move',
          path,
          target: joinFile(fileParent(path), name),
          version: expected,
        });
      })
      .catch((error: unknown) => actions.notifyToast(error instanceof Error ? error.message : '重命名失败'));
  };
  const agent = tab.kind === 'chat' ? (tab.session.pendingSwitch ?? tab.session.activeAgent) : null;
  const activityStatus = tab.kind === 'chat' ? chatActivity(tab.session) : undefined;
  const isDragging = dnd.drag?.tabId === tab.id;
  const focused = shell.activeGroupId === group.id;
  const folder = shell.workspace.path.split(/[\\/]/).filter(Boolean).at(-1);

  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = () => setMenuOpen(false);
    window.addEventListener('blur', dismiss);
    window.addEventListener('work:dismiss-tab-menu', dismiss);
    return () => {
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('work:dismiss-tab-menu', dismiss);
    };
  }, [menuOpen]);

  return (
    <ContextMenuPrimitive.Root modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
      <ContextMenuPrimitive.Trigger asChild disabled={editing}>
        <div
          ref={tabRef}
          className={cn('workbench-title', tab.kind === 'file' && tab.preview && 'italic')}
          data-preview={(tab.kind === 'file' && tab.preview) || undefined}
          onContextMenu={(event) => {
            event.stopPropagation();
            if (!menuOpen && !editing) window.dispatchEvent(new Event('work:dismiss-tab-menu'));
          }}
          data-tab-id={tab.id}
          data-tab-title={title}
          data-closes-on-middle-click={!tab.pinned && !editing}
          data-pinned={tab.pinned ? 'true' : 'false'}
          data-unsaved={isDirtyFileTab(tab) || undefined}
          data-tab-color={tab.color ?? undefined}
          data-active="true"
          data-dragging={isDragging}
          data-agent-activity-status={activityStatus}
          role="button"
          tabIndex={0}
          aria-label={title}
          onClick={() => {
            actions.activateTab(group.id, tab.id);
          }}
          onDoubleClick={(event) => {
            if (editing) return;
            if (tab.kind === 'file') return actions.keepPreview(tab.id);
            event.stopPropagation();
            beginRename();
          }}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (!editing && openKeyboardContextMenu(event)) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              actions.activateTab(group.id, tab.id);
            }
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || editing) return;
            dnd.startDrag(event, {
              tabId: tab.id,
              sourceGroupId: group.id,
              title,
              kind: tab.kind,
              agent,
            });
          }}
          onMouseDown={(event) => {
            if (event.button === 1) event.preventDefault();
          }}
          onMouseUp={(event) => {
            if (event.button === 1) event.preventDefault();
          }}
          onAuxClick={(event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            event.stopPropagation();
            if (!tab.pinned && !editing) actions.closeTab(group.id, tab.id);
          }}
        >
          {activityStatus === 'working' || activityStatus === 'waiting' ? (
            <ChatActivityMark waiting={activityStatus === 'waiting'} className="mr-1" />
          ) : activityStatus === 'failed' ? (
            <span className="bg-destructive mr-1.5 size-2 shrink-0 rounded-full" aria-label="对话失败" />
          ) : tab.kind === 'chat' && tab.session.hasUnreadReply ? (
            <Bell className="mr-1 size-3 shrink-0 fill-current text-amber-500" aria-label="未读回复" />
          ) : null}
          {tab.kind === 'terminal' && !tab.agent ? (
            <span className="bg-foreground/[0.055] shrink-0 rounded px-1 py-0.5 text-[10px] leading-3 font-normal">终端</span>
          ) : tab.kind === 'file' ? (
            tab.gitView ? (
              tab.gitView.kind === 'graph' ? (
                <GitGraph />
              ) : (
                <FileDiff />
              )
            ) : (
              <FileTypeIcon path={tab.path} className="size-3.5" />
            )
          ) : null}
          {!editing && tab.kind === 'chat' && focused && folder ? (
            <span className="pane-project">
              <Folder /> <span className="truncate">{folder}</span>
              <span className="opacity-60">/</span>
            </span>
          ) : null}
          {tab.kind === 'terminal' && !tab.agent && <Folder className="opacity-75" />}
          {tab.pinned && <Pin aria-label="已固定" className="fill-current" />}
          {isDirtyFileTab(tab) && <span className="size-1.5 shrink-0 rounded-full bg-current" aria-label="未保存" />}
          {rename ? (
            <Input
              surface="plain"
              ref={focusRenameInput}
              className="tab-rename-input"
              data-tab-rename-input="true"
              aria-label={`重命名 ${title}`}
              value={rename.value}
              spellCheck={false}
              onChange={(event) => setRename({ ...rename, value: event.target.value })}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onAuxClick={(event) => event.stopPropagation()}
              onBlur={() => finishRename(true)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter' || event.key === 'Escape') {
                  event.preventDefault();
                  finishRename(event.key === 'Enter');
                  requestAnimationFrame(() => tabRef.current?.focus());
                }
              }}
            />
          ) : (
            <>
              <span className="truncate" ref={titleOnOverflow(title)}>
                {title}
              </span>
              {tab.kind === 'terminal' && (tab.pane.status === 'exited' || tab.pane.status === 'error') && (
                <span className="shrink-0 text-[10px]" title={tab.pane.error}>
                  {tab.pane.status === 'error' ? '错误' : '已退出'}
                </span>
              )}
              {tab.color ? (
                <span
                  data-tab-color-dot=""
                  className="mr-1.5 size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: tab.color }}
                  aria-hidden="true"
                />
              ) : null}
            </>
          )}
        </div>
      </ContextMenuPrimitive.Trigger>
      <TabContextMenu
        group={group}
        tab={tab}
        onRename={() => {
          renameAfterMenu.current = true;
        }}
        onCloseAutoFocus={(event) => {
          if (!renameAfterMenu.current) return;
          renameAfterMenu.current = false;
          event.preventDefault();
          beginRename();
        }}
      />
    </ContextMenuPrimitive.Root>
  );
}

const TAB_SPLIT_DIRECTIONS = [
  { label: '向右', Icon: ArrowRight, direction: 'row', side: 'after' },
  { label: '向左', Icon: ArrowLeft, direction: 'row', side: 'before' },
  { label: '向下', Icon: ArrowDown, direction: 'column', side: 'after' },
  { label: '向上', Icon: ArrowUp, direction: 'column', side: 'before' },
] as const;

const TAB_COLORS = [
  { value: null, label: '无颜色' },
  { value: '#a855f7', label: '紫色' },
  { value: '#ec4899', label: '粉色' },
  { value: '#ef4444', label: '红色' },
  { value: '#f97316', label: '橙色' },
  { value: '#eab308', label: '黄色' },
  { value: '#22c55e', label: '绿色' },
  { value: '#14b8a6', label: '青色' },
  { value: '#9ca3af', label: '灰色' },
] as const;

// Use the unstyled Radix item so swatches don't inherit the full-width menu row layout.
const TabColorSwatch = ContextMenuPrimitive.ContextMenuRadioItem;

function TabColorPicker({ color, onSelect }: { color: string | null; onSelect: (color: string | null) => void }) {
  const [highlight, setHighlight] = useState<string | null>(null);
  const label = highlight ?? TAB_COLORS.find((entry) => entry.value && entry.value === color)?.label;
  return (
    <ContextMenuPrimitive.Group className="px-2.5 pt-1.5 pb-1">
      <ContextMenuPrimitive.Label className="text-2xs text-muted-foreground mb-1 flex justify-between gap-2 p-0 font-semibold">
        标签页颜色 <span className="truncate font-medium">{label}</span>
      </ContextMenuPrimitive.Label>
      <ContextMenuPrimitive.RadioGroup
        value={color ?? ''}
        onValueChange={(value) => onSelect(value || null)}
        className="-mx-1 flex flex-wrap items-center gap-2 p-1"
        data-tab-color-track=""
      >
        {TAB_COLORS.map(({ value, label: name }) => (
          <TabColorSwatch
            key={name}
            value={value ?? ''}
            aria-label={name}
            data-slot="tab-color-swatch"
            data-empty={value === null}
            className="tab-color-swatch"
            style={value ? { backgroundColor: value } : undefined}
            onPointerEnter={() => setHighlight(name)}
            onPointerLeave={() => setHighlight(null)}
            onFocus={(event) => {
              setHighlight(name);
              if (event.currentTarget.matches(':focus-visible')) {
                event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }
            }}
            onBlur={() => setHighlight(null)}
          />
        ))}
      </ContextMenuPrimitive.RadioGroup>
    </ContextMenuPrimitive.Group>
  );
}

function TabContextMenu({
  group,
  tab,
  onRename,
  onCloseAutoFocus,
}: {
  group: WorkbenchGroup;
  tab: WorkbenchTab;
  onRename: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { shell, actions } = useShell();
  const {
    labels: { 'rename-tab': renameTabShortcut, 'close-tab': closeTabShortcut, 'close-editors': closeEditorsShortcut },
  } = useKeyboardBindings();
  const itemClass = 'tab-context-item';
  const allowed = splitOptions(shell.grid, group.id);
  const divider = <ContextMenuPrimitive.Separator className="tab-context-separator" />;
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        aria-label="标签页菜单"
        className="tab-context-menu tab-context-positioned"
        collisionStrategy="shift"
        collisionPadding={8}
        onCloseAutoFocus={onCloseAutoFocus}
        onContextMenu={(event) => event.stopPropagation()}
      >
        {group.tabs.length > 1 ? (
          <ContextMenuPrimitive.Sub>
            <ContextMenuPrimitive.SubTrigger className={itemClass}>
              <Columns2 /> 将标签页移至拆分 <ChevronRight className="ml-auto" />
            </ContextMenuPrimitive.SubTrigger>
            <ContextMenuPrimitive.Portal>
              <ContextMenuPrimitive.SubContent alignOffset={-5} className="tab-context-menu tab-context-positioned">
                {TAB_SPLIT_DIRECTIONS.map(({ label, Icon, direction, side }) => (
                  <ContextMenuPrimitive.Item
                    key={label}
                    className={itemClass}
                    disabled={!allowed[direction]}
                    onSelect={() => actions.splitGroupWithTab(group.id, tab.id, group.id, direction, side)}
                  >
                    <Icon /> {label}
                  </ContextMenuPrimitive.Item>
                ))}
              </ContextMenuPrimitive.SubContent>
            </ContextMenuPrimitive.Portal>
          </ContextMenuPrimitive.Sub>
        ) : null}
        <ContextMenuPrimitive.Item
          className={itemClass}
          disabled={Boolean(groupWindowMoveBlockReason(group))}
          onSelect={() => {
            void actions.moveGroupToNewWindow(group.id);
          }}
        >
          <SquareArrowOutUpRight /> 移至新窗口
        </ContextMenuPrimitive.Item>
        {tab.kind === 'file' ? (
          <>
            {divider}
            <ContextMenuPrimitive.Item className={itemClass} disabled={!canRenameFile(tab)} onSelect={onRename}>
              <Pencil /> 重命名
              {renameTabShortcut && <span className="tab-context-shortcut">{renameTabShortcut}</span>}
            </ContextMenuPrimitive.Item>
          </>
        ) : null}
        {tab.kind === 'chat' ? (
          <>
            {divider}
            <ContextMenuPrimitive.Item
              className={itemClass}
              data-tab-action="continue-in-terminal"
              onSelect={() => {
                const agent = tab.session.pendingSwitch ?? tab.session.activeAgent;
                const modelId = tab.session.selections[agent]?.model ?? '';
                void actions.continueInTerminal({
                  workspacePath: shell.workspace.path,
                  agent,
                  ...terminalResumeSource(tab.session, agent),
                  model: modelId,
                });
              }}
            >
              <SquareTerminal /> 在终端中继续
            </ContextMenuPrimitive.Item>
          </>
        ) : null}
        {divider}
        <ContextMenuPrimitive.Item className={itemClass} onSelect={() => actions.togglePin(group.id, tab.id)}>
          {tab.pinned ? <PinOff /> : <Pin />}
          {tab.pinned ? '取消固定标签' : '固定标签'}
        </ContextMenuPrimitive.Item>
        <ContextMenuPrimitive.Item className={itemClass} onSelect={() => copyTabReference(tab, actions.notifyToast)}>
          <Copy /> 复制标签页 ID
        </ContextMenuPrimitive.Item>
        {divider}
        <ContextMenuPrimitive.Item className={itemClass} onSelect={() => actions.closeTab(group.id, tab.id)}>
          <X /> 关闭标签页
          <span className="tab-context-shortcut">{closeTabShortcut}</span>
        </ContextMenuPrimitive.Item>
        <ContextMenuPrimitive.Item
          className={itemClass}
          disabled={group.tabs.length <= 1}
          onSelect={() => actions.closeOtherTabs(group.id, tab.id)}
        >
          <CopyX /> 关闭其他标签页
        </ContextMenuPrimitive.Item>
        {tab.kind === 'file' ? (
          <ContextMenuPrimitive.Item className={itemClass} onSelect={() => actions.closeEditorTabs(group.id)}>
            <ListX /> 关闭所有编辑器标签页
            <span className="tab-context-shortcut">{closeEditorsShortcut}</span>
          </ContextMenuPrimitive.Item>
        ) : null}
        {shell.paneCount > 1 && group.tabs.length > 1 ? (
          <>
            {divider}
            <ContextMenuPrimitive.Item className={itemClass} data-destructive="" onSelect={() => actions.closePane(group.id)}>
              <X /> 关闭分栏
            </ContextMenuPrimitive.Item>
          </>
        ) : null}
        {divider}
        {tab.kind === 'chat' || tab.kind === 'terminal' ? (
          <>
            <ContextMenuPrimitive.Item className={itemClass} onSelect={onRename}>
              <Pencil /> 更改标题
              {renameTabShortcut ? <span className="tab-context-shortcut">{renameTabShortcut}</span> : null}
            </ContextMenuPrimitive.Item>
            <TabColorPicker color={tab.color ?? null} onSelect={(color) => actions.setTabColor(group.id, tab.id, color)} />
            {tab.kind === 'terminal' && tab.command ? (
              <ContextMenuPrimitive.Item className={itemClass} onSelect={() => copyFilePath(tab.command)}>
                <Copy /> 复制终端命令
              </ContextMenuPrimitive.Item>
            ) : null}
          </>
        ) : !tab.path ? (
          <TabColorPicker color={tab.color ?? null} onSelect={(color) => actions.setTabColor(group.id, tab.id, color)} />
        ) : (
          <>
            {isMarkdown(tab.path) && !tab.readOnly && !tab.sessionLog && !tab.gitView ? (
              <>
                <ContextMenuPrimitive.Item
                  className={itemClass}
                  onSelect={() => actions.openMarkdownPreview(tab.path, group.id, tab.id)}
                >
                  <Eye /> 打开 Markdown 预览
                </ContextMenuPrimitive.Item>
                {divider}
              </>
            ) : null}
            <ContextMenuPrimitive.Item
              className={itemClass}
              onSelect={() => copyFilePath(`${tab.projectPath.replace(/\/$/, '')}/${tab.path}`)}
            >
              <Copy /> 复制路径
            </ContextMenuPrimitive.Item>
            <ContextMenuPrimitive.Item className={itemClass} onSelect={() => copyFilePath(tab.path)}>
              <Copy /> 复制相对路径
            </ContextMenuPrimitive.Item>
            {!tab.sessionLog && !tab.gitView && (
              <>
                {divider}
                <ContextMenuPrimitive.Item
                  className={itemClass}
                  disabled={!isMyGo()}
                  onSelect={() =>
                    void AppService.revealWorkspaceItem(tab.projectPath, tab.path).catch((e: unknown) =>
                      actions.notifyToast(e instanceof Error ? e.message : '无法显示文件'),
                    )
                  }
                >
                  <ExternalLink /> {IS_MAC ? '在访达中显示' : '在文件管理器中显示'}
                </ContextMenuPrimitive.Item>
              </>
            )}
          </>
        )}
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  );
}

function PaneHeader({
  group,
  tab,
  edges,
  menu,
  menuOpen,
  setMenuOpen,
}: {
  group: WorkbenchGroup;
  tab: WorkbenchTab | undefined;
  edges: PaneEdges;
  menu?: ReactNode;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
}) {
  const { shell, actions } = useShell();
  const { labels, terminalFirst } = useKeyboardBindings();
  const { project, commands } = useProjectQuickCommands();
  const trigger = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<'new' | 'commands' | 'add' | null>(null);
  const focused = shell.activeGroupId === group.id;
  const expanded = shell.expandedGroupId === group.id;
  const dnd = useWorkbenchDnd();
  const pluginTask = group.pluginTask;
  const allowed = splitOptions(shell.grid, group.id);
  const split = (direction: 'row' | 'column') =>
    tab?.kind === 'terminal' ? actions.splitTerminalPane(group.id, tab.id, direction) : actions.splitGroup(group.id, direction);
  const moveBlock = !isMyGo() || !!groupWindowMoveBlockReason(group);
  const newChat = () => {
    actions.createTab(group.id);
    focusPaneComposer();
  };
  const showShortcuts = tab?.kind !== 'terminal' || !terminalFirst;
  const close = () => (tab ? actions.closeTab(group.id, tab.id) : actions.closePane(group.id));
  const displayed = visiblePanes(shell.grid);
  return (
    <header
      className="workbench-pane-header"
      data-tab-group-strip-id={group.id}
      data-shell-top-strip={edges.top ? '' : undefined}
      data-worktree-id={
        group.pluginTask?.task.target?.workspacePath ||
        group.pluginTask?.task.scope.workspacePath ||
        shell.workspace.path ||
        undefined
      }
      data-top-left={edges.top && edges.left ? '' : undefined}
      data-top-right={edges.top && edges.right ? '' : undefined}
    >
      {edges.top && edges.left && (
        <Button
          variant="plain"
          type="button"
          className="workbench-strip-btn workbench-mobile-sidebar-btn"
          aria-label="显示工作区侧边栏"
          shortcut="toggle-left"
          tooltipSide="bottom"
          onClick={() => {
            actions.setSidebarOpen(true);
            actions.revealActiveWorkspace();
          }}
        >
          <PanelLeft />
        </Button>
      )}
      {pluginTask ? (
        <button
          type="button"
          data-tab-id={group.id}
          className="workbench-title"
          data-dragging={dnd.drag?.sourceGroupId === group.id}
          title={pluginTask.task.prompt}
          onDoubleClick={() => actions.toggleExpandGroup(group.id)}
          onPointerDown={(event) => {
            if (event.button === 0)
              dnd.startDrag(event, {
                tabId: group.id,
                sourceGroupId: group.id,
                title: pluginTask.task.name,
                kind: 'plugin-task',
                agent: null,
              });
          }}
        >
          <Bot />
          <span className="truncate">{pluginTask.task.name}</span>
          {pluginTask.pinned && <Pin />}
          <span
            className={cn(
              'shrink-0 font-normal',
              pluginTask.task.status === 'failed'
                ? 'text-destructive'
                : pluginTask.task.status === 'waiting'
                  ? 'text-theme-accent'
                  : 'text-muted-foreground',
            )}
          >
            {pluginTaskStatus(pluginTask.task)}
          </span>
        </button>
      ) : tab ? (
        <PaneTitle key={tab.id} group={group} tab={tab} />
      ) : (
        <span className="workbench-title">新建会话</span>
      )}
      <div className="workbench-pane-actions">
        {edges.top && edges.right && (
          <Button
            variant="plain"
            type="button"
            className="workbench-strip-btn workbench-mobile-theme-btn"
            tooltip
            tooltipSide="bottom"
            aria-label={shell.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            onClick={actions.toggleTheme}
          >
            {shell.theme === 'dark' ? <Sun /> : <Moon />}
          </Button>
        )}
        {shell.paneCount > 1 && (
          <Button
            variant="plain"
            type="button"
            className="workbench-strip-btn"
            shortcut="expand-pane"
            tooltipSide="bottom"
            aria-label={expanded ? '还原窗格' : '展开窗格'}
            onClick={() => actions.toggleExpandGroup(group.id)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
        )}
        {pluginTask ? (
          <>
            <Button
              variant="plain"
              type="button"
              className="workbench-strip-btn"
              aria-label="查看所属话题"
              tooltip
              onClick={() => actions.openPluginPage(pluginTask.task.page)}
            >
              <ExternalLink />
            </Button>
            <Button
              variant="plain"
              type="button"
              className="workbench-strip-btn"
              aria-label={pluginTask.pinned ? '取消固定任务' : '固定任务'}
              aria-pressed={pluginTask.pinned}
              tooltip
              onClick={() => actions.updatePluginPane(group.id, { pinned: !pluginTask.pinned })}
            >
              {pluginTask.pinned ? <PinOff /> : <Pin />}
            </Button>
          </>
        ) : (
          <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                ref={trigger}
                variant="plain"
                type="button"
                className="workbench-strip-btn"
                aria-label="窗格操作"
                tooltip="更多"
                tooltipSide="bottom"
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={4}
              aria-label="窗格菜单"
              className="w-[206px] p-1 [&_[role=menuitem]]:min-h-7.5 [&_[role=menuitem]]:gap-2.5"
              onCloseAutoFocus={(event) => {
                if (picker || !focused) event.preventDefault();
              }}
            >
              {tab?.kind === 'chat' && (
                <BoundChat groupId={group.id} tabId={tab.id}>
                  <ChatPaneMenu trigger={trigger} />
                </BoundChat>
              )}
              {menu}
              <DropdownMenuItem onSelect={() => actions.openTerminalTab({ groupId: group.id })}>
                <SquareTerminal /> 打开终端{showShortcuts && <DropdownMenuShortcut>{labels['new-tab']}</DropdownMenuShortcut>}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  actions.setSidebarOpen(true);
                  actions.revealActiveWorkspace();
                }}
              >
                <LocateFixed /> 在侧栏中定位
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem data-chat-header-action="new-chat" onSelect={newChat}>
                <MessageSquarePlus /> 新建聊天
                {showShortcuts && <DropdownMenuShortcut>{labels['new-agent']}</DropdownMenuShortcut>}
              </DropdownMenuItem>
              <DropdownMenuItem data-pane-menu-item="new" onSelect={() => setPicker('new')}>
                <Plus /> 新建标签页
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={!allowed.row && !allowed.column}>
                  <Columns2 /> 分屏
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem data-chat-header-action="split-right" disabled={!allowed.row} onSelect={() => split('row')}>
                    <Columns2 /> 向右拆分{showShortcuts && <DropdownMenuShortcut>{labels['split-right']}</DropdownMenuShortcut>}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={!allowed.column} onSelect={() => split('column')}>
                    <Rows2 /> 向下拆分{showShortcuts && <DropdownMenuShortcut>{labels['split-down']}</DropdownMenuShortcut>}
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <PanelsTopLeft /> 切换会话和文件
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-[min(65vh,420px)] w-64 overflow-y-auto">
                  {[...shell.paneGroups.values()].flatMap(({ group: target, workspace }) =>
                    target.tabs.map((row) => (
                      <DropdownMenuItem
                        key={row.id}
                        disabled={row.id === tab?.id}
                        onSelect={() => actions.activateTab(target.id, row.id)}
                      >
                        {row.kind === 'chat' ? (
                          <AgentIcon agent={row.session.pendingSwitch ?? row.session.activeAgent} size={14} />
                        ) : row.kind === 'terminal' ? (
                          <SquareTerminal />
                        ) : (
                          <FileText />
                        )}
                        <span className="min-w-0 flex-1 truncate">{tabTitle(row)}</span>
                        <span className="text-muted-foreground max-w-20 truncate text-[11px]">
                          {workspace.path.split(/[\\/]/).filter(Boolean).at(-1)}
                        </span>
                      </DropdownMenuItem>
                    )),
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              {tab && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger disabled={moveBlock && displayed.length < 2}>
                    <SquareArrowOutUpRight /> 移到分组
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-[min(65vh,380px)] w-52 overflow-y-auto">
                    {displayed.map(({ id }, index) => {
                      if (id === group.id) return null;
                      const other = shell.paneGroups.get(id)?.group;
                      const active = other?.tabs.find((row) => row.id === other.activeTabId);
                      return (
                        <DropdownMenuItem key={id} onSelect={() => actions.moveTab(group.id, tab.id, id, null)}>
                          <span className="text-muted-foreground">{index + 1}</span>
                          <span className="truncate">{active ? tabTitle(active) : '空窗格'}</span>
                        </DropdownMenuItem>
                      );
                    })}
                    {displayed.length > 1 && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      disabled={moveBlock}
                      data-pane-menu-item="move-group-new-window"
                      onSelect={() => void actions.moveGroupToNewWindow(group.id)}
                    >
                      <SquareArrowOutUpRight /> 移至新窗口
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              <DropdownMenuSeparator />
              {tab && (
                <>
                  <DropdownMenuItem
                    disabled={tab.kind === 'file' && !canRenameFile(tab)}
                    onSelect={() =>
                      requestAnimationFrame(() =>
                        document
                          .querySelector('[data-tab-id="' + CSS.escape(tab.id) + '"]')
                          ?.dispatchEvent(new Event(RENAME_TAB_EVENT)),
                      )
                    }
                  >
                    <Pencil /> {tab.kind === 'file' ? '重命名' : '更改标题'}
                    <DropdownMenuShortcut>{labels['rename-tab']}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => actions.togglePin(group.id, tab.id)}>
                    {tab.pinned ? <PinOff /> : <Pin />}
                    {tab.pinned ? '取消固定' : '固定'}
                  </DropdownMenuItem>
                </>
              )}
              {commands.length > 0 && (
                <DropdownMenuItem onSelect={() => setPicker('commands')}>
                  <Play /> 快捷命令<DropdownMenuShortcut>{labels['quick-commands']}</DropdownMenuShortcut>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem data-pane-menu-item="add-command" onSelect={() => setPicker('add')}>
                <Plus /> 添加快捷命令…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button
          variant="plain"
          type="button"
          className="workbench-strip-btn tab-close"
          data-tab-close-button="true"
          data-keep-pane-focus=""
          aria-label={pluginTask ? '关闭 ' + pluginTask.task.name : tab ? '关闭 ' + tabTitle(tab) : '关闭窗格'}
          tooltip="关闭窗格"
          shortcut={isMyGo() && focused && showShortcuts ? 'close-tab' : undefined}
          tooltipSide="bottom"
          onPointerDown={(event) => event.preventDefault()}
          onClick={close}
        >
          <X />
        </Button>
        <Popover open={picker === 'new'} onOpenChange={(open) => setPicker(open ? 'new' : null)}>
          <PopoverAnchor className="pointer-events-none absolute right-6 bottom-0" />
          <PopoverContent
            aria-label="新建标签页"
            align="end"
            sideOffset={6}
            tone="menu"
            className="shadow-floating w-72 max-w-[calc(100vw-1rem)] rounded-lg p-1"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <NewTabMenu groupId={group.id} onClose={() => setPicker(null)} />
          </PopoverContent>
        </Popover>
        <QuickCommandPopover
          group={group}
          focused={focused}
          open={picker === 'commands'}
          setOpen={(open) => setPicker(open ? 'commands' : null)}
        />
        {picker === 'add' && <QuickCommandDialog current={{ action: 'add' }} project={project} close={() => setPicker(null)} />}
      </div>
    </header>
  );
}

const outerEdges = { top: true, right: true, bottom: true, left: true };
type PaneEdges = typeof outerEdges;

function GroupView({ group, rect }: { group: WorkbenchGroup; rect: PaneRect }) {
  const { shell, actions } = useShell();
  const [menuOpen, setMenuOpen] = useState(false);
  const isActiveGroup = shell.activeGroupId === group.id;
  const isExpanded = shell.expandedGroupId === group.id;
  const hidden = !!shell.expandedGroupId && !isExpanded;
  const activeTab = group.tabs.find((tab) => tab.id === group.activeTabId);
  const { x, y, width, height } = rect;
  const edges = isExpanded ? outerEdges : { top: y === 0, left: x === 0, right: x + width > 99.999, bottom: y + height > 99.999 };
  const renderPane = (body: ReactNode, menu?: ReactNode) => (
    <>
      <div className="workbench-pane-heading">
        <PaneHeader group={group} tab={activeTab} edges={edges} menu={menu} menuOpen={menuOpen} setMenuOpen={setMenuOpen} />
      </div>
      <div
        className="workbench-tab-body"
        data-tab-group-body-id={group.id}
        data-worktree-id={
          group.pluginTask?.task.target?.workspacePath ||
          group.pluginTask?.task.scope.workspacePath ||
          shell.workspace.path ||
          undefined
        }
        data-edge-top={edges.top || undefined}
        data-edge-right={edges.right || undefined}
        data-edge-bottom={edges.bottom || undefined}
        data-edge-left={edges.left || undefined}
      >
        {body}
      </div>
    </>
  );

  return (
    <div
      className="workbench-pane"
      hidden={hidden}
      style={isExpanded ? { inset: 0 } : gridPosition(rect)}
      data-tab-group-id={group.id}
      data-active-group={isActiveGroup ? '' : undefined}
      data-active-kind={group.pluginTask ? 'plugin-task' : (activeTab?.kind ?? 'landing')}
      data-shell-top-strip={edges.top ? '' : undefined}
      onDragOverCapture={(event) => {
        if (
          group.pluginTask ||
          !hasFileDrag(event.dataTransfer) ||
          (event.target instanceof Element && event.target.closest('[data-terminal-pane],[data-native-chat-root]'))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDropCapture={(event) => {
        if (
          group.pluginTask ||
          !hasFileDrag(event.dataTransfer) ||
          (event.target instanceof Element && event.target.closest('[data-terminal-pane],[data-native-chat-root]'))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        const drag = readFileDrag(event.dataTransfer, JSON.stringify(fileScopeOf(shell.workspace)));
        if (!drag || shell.workspaceBusy) {
          actions.notifyToast('当前工作区已变更，请重新拖入');
          return;
        }
        const files = drag.rows.filter((row) => !row.directory && !row.linked && !row.symlink);
        if (files.length !== drag.rows.length) actions.notifyToast('编辑器只能打开文件，已跳过文件夹和链接');
        for (const file of files) actions.openFile(file.path, group.id, undefined, 'permanent');
      }}
      onPointerDownCapture={(event) => {
        if (event.button === 1 || (event.target instanceof Element && event.target.closest('.tab-close, [data-keep-pane-focus]')))
          return;
        if (shell.activeGroupId !== group.id) actions.setActiveGroup(group.id);
      }}
      onFocusCapture={() => {
        if (shell.activeGroupId !== group.id) actions.setActiveGroup(group.id);
      }}
      onContextMenu={(event) => {
        if (event.defaultPrevented || group.pluginTask) return;
        // Leave editing commands and spelling suggestions to the WebView.
        if (event.target instanceof Element && event.target.matches(':read-write')) return;
        event.preventDefault();
        if (shell.activeGroupId !== group.id) actions.setActiveGroup(group.id);
        setMenuOpen(true);
      }}
    >
      {group.pluginTask ? (
        renderPane(
          <PluginTaskPane
            key={group.pluginTask.task.ref.dispatchId}
            pane={group.pluginTask}
            groupId={group.id}
            onLoadErrorClose={() => actions.closePane(group.id)}
          />,
        )
      ) : !activeTab ? (
        renderPane(<SplitPaneLanding groupId={group.id} autoFocus={isActiveGroup} />)
      ) : activeTab.kind === 'terminal' ? (
        <TerminalPane
          key={activeTab.id}
          groupId={group.id}
          tabId={activeTab.id}
          pane={activeTab.pane}
          active={isActiveGroup}
          renderPane={renderPane}
          loadingFallback={renderPane(null)}
        />
      ) : (
        renderPane(
          activeTab.kind === 'chat' ? (
            <BoundChat key={activeTab.id} groupId={group.id} tabId={activeTab.id}>
              <ChatPane />
            </BoundChat>
          ) : activeTab.gitView ? (
            <GitReviewPane key={activeTab.id} groupId={group.id} tab={activeTab} view={activeTab.gitView} />
          ) : (
            <FilePane key={activeTab.id} groupId={group.id} tab={activeTab} />
          ),
        )
      )}
    </div>
  );
}

function PaneGridView() {
  const { shell, actions } = useShell();
  const { panes, dividers } = useMemo(() => gridPlacements(shell.grid), [shell.grid]);
  const previewResize = useCallback(
    (id: string, host: HTMLElement) => {
      const measure = (positions: ReturnType<typeof gridPlacements>) => [
        ...positions.panes,
        ...positions.dividers.map((divider) => ({ ...dividerRect(divider), id: divider.id })),
      ];
      const elements = new Map(
        Array.from(host.children, (element) => {
          const node = element as HTMLElement;
          return [node.dataset['tabGroupId'] ?? node.dataset['splitId'], node] as const;
        }),
      );
      const sides = { x: 'left', y: 'top', width: 'width', height: 'height' } as const;
      const keys = Object.keys(sides) as (keyof PaneRect)[];
      const original = new Map(measure({ panes, dividers }).map((rect) => [rect.id, rect]));
      let previous = original;
      return {
        update(ratio: number) {
          const next = new Map(measure(gridPlacements(resizeGrid(shell.grid, id, ratio))).map((rect) => [rect.id, rect]));
          for (const [key, rect] of next) {
            const node = elements.get(key);
            if (!node) continue;
            for (const axis of keys) {
              const value = rect[axis];
              if (value === undefined || value === previous.get(key)?.[axis]) continue;
              node.style[sides[axis]] = value === original.get(key)?.[axis] ? '' : value + '%';
            }
          }
          previous = next;
        },
        clear() {
          for (const [key, rect] of previous) {
            const node = elements.get(key);
            if (!node) continue;
            for (const axis of keys) {
              if (rect[axis] !== original.get(key)?.[axis]) node.style[sides[axis]] = '';
            }
          }
        },
      };
    },
    [shell.grid, panes, dividers],
  );
  return (
    <>
      {panes.map((rect) => {
        const item = shell.paneGroups.get(rect.id);
        return (
          item && (
            <PaneScope key={rect.id} groupId={rect.id}>
              <GroupView group={item.group} rect={rect} />
            </PaneScope>
          )
        );
      })}
      {!shell.expandedGroupId &&
        dividers.map((divider) => (
          <SplitHandle key={divider.id} divider={divider} onResize={actions.setSplitRatio} previewResize={previewResize} />
        ))}
    </>
  );
}

export function WorkbenchSurface({ landing }: { landing: ReactNode }) {
  const { shell, actions } = useShell();
  const narrowViewport = useIsNarrowViewport();
  const [drag, setDrag] = useState<DragState | null>(null);
  const belowHeader = !shell.sidebarOpen && !narrowViewport;
  const [quickOpen, setQuickOpen] = useState(false);
  const connectedToRightSidebar = shell.rightSidebarOpen;

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const action = shortcutAction(event);
      if (
        !action ||
        shell.settingsOpen ||
        shell.pinnedTabClose ||
        shell.runningTabClose ||
        shell.dirtyFileClose ||
        shell.bulkTabClose ||
        shortcutCovered() ||
        terminalOwnsShortcut(event, action)
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      const paneTarget = target?.closest(
        '[data-native-chat-prompt-editor], .xterm, .monaco-editor textarea.inputarea, [data-markdown-editor]',
      );
      if (action === 'save' && isMyGo()) {
        const group = shell.paneGroups.get(shell.activeGroupId)?.group;
        const tab = group?.tabs.find((entry) => entry.id === group.activeTabId);
        if (tab?.kind === 'file') {
          event.preventDefault();
          void actions.saveFile(tab.id);
        }
        return;
      }
      const shortcut = workbenchShortcut(event);
      if (!shortcut || shortcut === 'open-settings') return;
      if (!workbenchShortcutTargetAllows(event, shortcut) && !paneTarget) return;
      if (paneTarget && !target?.closest('.xterm') && ['Enter', 'Backspace', 'Delete', 'Home', 'End'].includes(event.key)) return;
      if (shortcut === 'quick-open') {
        if (shell.workspace.path && !shell.workspaceBusy) {
          event.preventDefault();
          setQuickOpen(true);
        }
        return;
      }
      // In browser preview, only handle non-destructive or explicit app shortcuts; in MyGo desktop handle all.
      if (!isMyGo() && (shortcut === 'close-tab' || shortcut === 'close-editors' || shortcut === 'rename-tab')) return;
      const group = shell.paneGroups.get(shell.activeGroupId)?.group;
      if (!group) return;
      const tab = group.tabs.find((entry) => entry.id === group.activeTabId);
      if (shortcut === 'new-markdown' || shortcut === 'open-markdown') {
        if (!isMyGo() || !shell.workspace.path || shell.workspaceBusy) return;
        event.preventDefault();
        requestMarkdown(shortcut === 'new-markdown' ? 'new' : 'open', group.id);
        return;
      }
      if (shortcut === 'expand-pane') {
        if (shell.paneCount < 2) return;
        event.preventDefault();
        actions.toggleExpandGroup(group.id);
        return;
      }
      if (shortcut === 'previous-pane' || shortcut === 'next-pane') {
        const groups = visiblePanes(shell.grid).map((cell) => shell.paneGroups.get(cell.id)!.group);
        if (groups.length < 2) return;
        const at = groups.findIndex((g) => g.id === group.id);
        const next = groups[(at + (shortcut === 'next-pane' ? 1 : -1) + groups.length) % groups.length]!;
        event.preventDefault();
        actions.setActiveGroup(next.id);
        if (next.activeTabId) focusTabContent(next.id, next.activeTabId);
        else focusPaneComposer(next.id);
        return;
      }
      if (shortcut === 'reopen-tab') {
        if (isMyGo()) {
          event.preventDefault();
          actions.reopenClosedTab();
        }
        return;
      }
      if (shortcut === 'new-tab' || shortcut === 'new-agent') {
        event.preventDefault();
        if (shortcut === 'new-tab') return actions.openTerminalTab(group.pluginTask ? {} : { groupId: group.id });
        actions.createTab(group.pluginTask ? undefined : group.id);
        focusPaneComposer();
        return;
      }
      if (shortcut === 'move-tab-left' || shortcut === 'move-tab-right') {
        if (!tab) return;
        event.preventDefault();
        const offset = shortcut === 'move-tab-left' ? -1 : 1;
        const cells = visiblePanes(shell.grid);
        const adjacent = cells[cells.findIndex((cell) => cell.id === group.id) + offset];
        if (adjacent) {
          actions.moveTab(group.id, tab.id, adjacent.id, null);
        } else if (cells.length === 1) {
          const neighbor = group.tabs[group.tabs.indexOf(tab) + offset];
          if (neighbor && !!neighbor.pinned === !!tab.pinned) {
            actions.moveTab(group.id, tab.id, group.id, neighbor.id, offset < 0 ? 'before' : 'after');
          }
        }
        return;
      }
      if (shortcut === 'rename-tab' && (!tab || (tab.kind === 'file' && !canRenameFile(tab)))) return;
      if ((shortcut === 'split-right' || shortcut === 'split-down') && tab?.kind !== 'chat' && tab?.kind !== 'terminal') return;
      event.preventDefault();
      if (shortcut === 'close-tab') {
        if (tab) actions.closeTab(group.id, tab.id);
        else actions.closePane(group.id);
      } else if (shortcut === 'close-editors') {
        actions.closeEditorTabs(group.id);
      } else if (shortcut === 'rename-tab' && tab) {
        document.querySelector(`[data-tab-id="${CSS.escape(tab.id)}"]`)?.dispatchEvent(new Event(RENAME_TAB_EVENT));
      } else if (shortcut === 'split-right' || shortcut === 'split-down') {
        const direction = shortcut === 'split-right' ? 'row' : 'column';
        if (tab?.kind === 'terminal') actions.splitTerminalPane(group.id, tab.id, direction);
        else actions.splitGroup(group.id, direction);
      }
    };
    return listenForWorkbenchKeys(handleKey);
  }, [
    actions,
    shell.paneCount,
    shell.grid,
    shell.paneGroups,
    shell.workspace.path,
    shell.workspaceBusy,
    shell.activeGroupId,
    shell.bulkTabClose,
    shell.dirtyFileClose,
    shell.pinnedTabClose,
    shell.runningTabClose,
    shell.settingsOpen,
  ]);

  const startDrag = useMemo<WorkbenchDnd['startDrag']>(
    () => (event, info) => {
      if (event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest('.tab-close')) return;
      const startX = event.clientX;
      const startY = event.clientY;
      let active = false;
      const preventSelection = (selectionEvent: Event) => selectionEvent.preventDefault();

      function cleanup() {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKeyDown);
        document.removeEventListener('selectstart', preventSelection);
        window.removeEventListener('blur', onCancel);
      }

      function onMove(moveEvent: PointerEvent) {
        if (!active) {
          if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
          active = true;
          window.getSelection()?.removeAllRanges();
        }
        const target = locateDropTarget(moveEvent.clientX, moveEvent.clientY, info);
        setDrag({
          ...info,
          x: moveEvent.clientX,
          y: moveEvent.clientY,
          ...target,
        });
      }

      function onUp(upEvent: PointerEvent) {
        cleanup();
        if (!active) {
          setDrag(null);
          return;
        }
        const target = locateDropTarget(upEvent.clientX, upEvent.clientY, info);
        setDrag(null);
        if (!target.targetGroupId || !target.mode) return;
        if (target.mode === 'end') {
          actions.moveTab(info.sourceGroupId, info.tabId, target.targetGroupId, null);
        } else {
          const [direction, side] = dropEdges[target.mode];
          actions.splitGroupWithTab(info.sourceGroupId, info.tabId, target.targetGroupId, direction, side);
        }
      }

      function onCancel() {
        cleanup();
        setDrag(null);
      }

      function onKeyDown(keyEvent: KeyboardEvent) {
        if (keyEvent.key === 'Escape') {
          cleanup();
          setDrag(null);
        }
      }

      document.addEventListener('selectstart', preventSelection);
      window.addEventListener('blur', onCancel);
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKeyDown);
    },
    [actions],
  );

  const dnd = useMemo<WorkbenchDnd>(() => ({ drag, startDrag }), [drag, startDrag]);

  return (
    <div
      className="workspace-shell-content"
      data-workspace-shell-content=""
      data-shell-card-below-header={belowHeader ? '' : undefined}
      data-shell-card-right-connected={connectedToRightSidebar ? '' : undefined}
    >
      <div
        className="workspace-page-column"
        data-app-page-column=""
        data-landing={shell.workspaceView !== 'workspace' || undefined}
      >
        <div
          className="workbench-root"
          data-workbench-root=""
          data-right-sidebar-closed={!shell.rightSidebarOpen ? '' : undefined}
        >
          <WorkbenchDragContext.Provider value={dnd}>
            {shell.workspaceView === 'workspace' ? <PaneGridView /> : shell.workspaceView === 'starting' ? null : landing}
            {drag && <PaneDropPreview drag={drag} />}
          </WorkbenchDragContext.Provider>
        </div>
      </div>
      {!shell.rightSidebarOpen && shell.workspaceView === 'workspace' ? (
        <Button
          variant="plain"
          type="button"
          className="workbench-floating-right-toggle"
          aria-label="切换右侧边栏"
          shortcut="toggle-right"
          tooltipSide="bottom"
          aria-expanded={false}
          onClick={actions.toggleRightSidebar}
        >
          <RightPanelGlyph />
        </Button>
      ) : null}
      {quickOpen && <QuickOpen key={shell.workspace.path} close={() => setQuickOpen(false)} />}
      <RecentTabSwitcher />
      {(shell.pluginTaskClose || shell.pinnedTabClose || shell.runningTabClose || shell.dirtyFileClose || shell.bulkTabClose) && (
        <WorkbenchCloseDialogs
          onLoadErrorClose={() => {
            if (shell.pluginTaskClose) actions.resolvePluginClose(shell.pluginTaskClose, false);
            if (shell.pinnedTabClose) actions.cancelClosePinnedTab();
            if (shell.runningTabClose) actions.resolveRunningTabClose(shell.runningTabClose, false, false);
            if (shell.dirtyFileClose) actions.resolveDirtyFileClose('cancel');
            if (shell.bulkTabClose) actions.resolveBulkTabClose(false);
          }}
        />
      )}
      {drag
        ? createPortal(
            <div
              className="tab-drag-ghost"
              style={{
                left: `${drag.x + 10}px`,
                top: `${drag.y + 12}px`,
                width: `${Math.min(220, Math.max(88, drag.title.length * 8 + 70))}px`,
              }}
            >
              <span className="tab-item-icon" aria-hidden="true">
                {drag.kind === 'plugin-task' ? (
                  <Bot className="size-3" />
                ) : drag.kind === 'chat' ? (
                  <AgentIcon agent={drag.agent} size={12} />
                ) : (
                  <FileText className="size-3" />
                )}
              </span>
              <span className="truncate">{drag.title}</span>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
