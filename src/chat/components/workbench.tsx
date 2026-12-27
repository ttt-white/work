import { FileTypeIcon } from './file-type-icon';
import { retryableDialog, retryableLazy } from './retryable-lazy';
import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { RunningCloseDialog, UnsavedFileDialog } from './editor-close';
import { SplitHandle } from './split-handle';
import { QuickCommandDialog, QuickCommandStrip, useProjectQuickCommands } from './quick-commands';
import {hasFileDrag,readFileDrag} from '@/chat/lib/workspace-drag';
import { fileName, fileNameError, fileParent, fileScopeOf, isMarkdown, joinFile } from '@/chat/lib/workspace-files';
import { openKeyboardContextMenu } from '@/chat/lib/keyboard-context-menu';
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
import * as ContextMenuPrimitive from 'radix-ui/context-menu';
import * as Dialog from 'radix-ui/dialog';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bell, ChevronRight, Columns2, Copy, CopyX, Ellipsis, ExternalLink, Eye, FileDiff, GitGraph, FileText, ListX, Maximize2, Minimize2, Moon, PanelLeft, Pencil, Pin, PinOff, Plus, Rows2, SquareArrowOutUpRight, SquareTerminal, Sun, Trash2, X } from 'lucide-react';
import { AgentIcon } from '@/chat/components/AgentIcon';
import { ChatActivityMark } from '@/chat/components/chat-activity-mark';
import { ChatPane } from '@/chat/components/chat-pane';
import { RecentTabSwitcher, flattenGroups, focusTabContent } from '@/chat/components/recent-tab-switcher';
import { focusPaneComposer } from '@/chat/lib/focus-pane-composer';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import {
  BoundChat,
  chatActivity,
  groupWindowMoveBlockReason,
  isDirtyFileTab,
  tabTitle,
  useShell,
  type FileTabState,
  type WorkbenchGroup,
  type WorkbenchNode,
  type WorkbenchTab,
} from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { IS_MAC, shortcutAction } from '@/chat/lib/keyboard-bindings';
import { useKeyboardBindings } from '@/chat/lib/use-keyboard-bindings';
import { listenForWorkbenchKeys, shortcutCovered, terminalOwnsShortcut, workbenchShortcut, workbenchShortcutTargetAllows } from '@/chat/lib/workbench-shortcuts';
import { requestMarkdown } from './markdown-commands';
import { cn } from '@/lib/class-names';

const SplitPaneLanding = retryableLazy('拆分面板', async () => ({
  default: (await import('./split-pane-landing')).SplitPaneLanding,
}));
const TerminalTab = retryableLazy('终端', async () => ({ default: (await import('./terminal-tab')).TerminalTab }));
const GitReviewPane = retryableLazy('Git 审查', async () => ({ default: (await import('./git-review-pane')).GitReviewPane }));
const NewTabMenu = retryableLazy('新标签菜单', () => import('./new-tab-menu'));
const FilePane = retryableLazy('文件', () => import('./file-pane'));

const QuickOpen = retryableDialog('转到文件', () => import('./quick-open'), ({ close }) => close());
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
  kind: WorkbenchTab['kind'];
  agent: AgentId | null;
};

type DropMode = 'before' | 'after' | 'end' | 'split-left' | 'split-right' | 'split-top' | 'split-bottom';

type DragState = DragInfo & {
  x: number;
  y: number;
  targetGroupId: string | null;
  targetTabId: string | null;
  mode: DropMode | null;
};

type DropTarget = Pick<DragState, 'targetGroupId' | 'targetTabId' | 'mode'>;

type WorkbenchDnd = {
  drag: DragState | null;
  startDrag: (event: ReactPointerEvent<HTMLElement>, info: DragInfo) => void;
};

const EMPTY_DROP_TARGET: DropTarget = { targetGroupId: null, targetTabId: null, mode: null };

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
  const slot = element.closest<HTMLElement>('[data-tab-slot-id]');
  if (slot && pane.contains(slot)) {
    const targetTabId = slot.dataset['tabSlotId'] ?? null;
    if (!targetTabId) return EMPTY_DROP_TARGET;
    if (targetTabId === info.tabId) return EMPTY_DROP_TARGET;
    const rect = slot.getBoundingClientRect();
    const mode: DropMode = x < rect.left + rect.width / 2 ? 'before' : 'after';
    return { targetGroupId, targetTabId, mode };
  }
  const body = element.closest<HTMLElement>('[data-tab-group-body-id]');
  if (body) {
    const rect = body.getBoundingClientRect();
    const edgeX = Math.min(120, rect.width * 0.28);
    const edgeY = Math.min(90, rect.height * 0.28);
    const centeredHorizontally = x > rect.left + rect.width * 0.2 && x < rect.right - rect.width * 0.2;
    const centeredVertically = y > rect.top + rect.height * 0.2 && y < rect.bottom - rect.height * 0.2;
    if (rect.height > 180 && y < rect.top + edgeY && centeredHorizontally) {
      return { targetGroupId, targetTabId: null, mode: 'split-top' };
    }
    if (rect.height > 180 && y > rect.bottom - edgeY && centeredHorizontally) {
      return { targetGroupId, targetTabId: null, mode: 'split-bottom' };
    }
    if (rect.width > 180 && x < rect.left + edgeX && centeredVertically) {
      return { targetGroupId, targetTabId: null, mode: 'split-left' };
    }
    if (rect.width > 180 && x > rect.right - edgeX && centeredVertically) {
      return { targetGroupId, targetTabId: null, mode: 'split-right' };
    }
    return { targetGroupId, targetTabId: null, mode: 'end' };
  }
  if (element.closest('[data-tab-group-strip-id]')) {
    return { targetGroupId, targetTabId: null, mode: 'end' };
  }
  return EMPTY_DROP_TARGET;
}

function splitOverlaySide(mode: DropMode | null): 'left' | 'right' | 'top' | 'bottom' | null {
  if (mode === 'split-left') return 'left';
  if (mode === 'split-right') return 'right';
  if (mode === 'split-top') return 'top';
  if (mode === 'split-bottom') return 'bottom';
  return null;
}

function findGroupInNode(node: WorkbenchNode, groupId: string): WorkbenchGroup | null {
  if (node.kind === 'group') return node.group.id === groupId ? node.group : null;
  return findGroupInNode(node.first, groupId) ?? findGroupInNode(node.second, groupId);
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

function TabItem({ group, tab, isActive }: { group: WorkbenchGroup; tab: WorkbenchTab; isActive: boolean }) {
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
  const isDropBefore = dnd.drag?.targetGroupId === group.id && dnd.drag.targetTabId === tab.id && dnd.drag.mode === 'before';
  const isDropAfter = dnd.drag?.targetGroupId === group.id && dnd.drag.targetTabId === tab.id && dnd.drag.mode === 'after';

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
          className="tab-slot"
          data-tab-strip-slot=""
          data-tab-slot-id={tab.id}
          onContextMenu={(event) => {
            event.stopPropagation();
            if (!menuOpen && !editing) window.dispatchEvent(new Event('work:dismiss-tab-menu'));
          }}
        >
          {isDropBefore ? <span className="tab-drop-line" data-side="before" /> : null}
          <div
            ref={tabRef}
            className={cn('tab-item', tab.kind === 'file' && tab.preview && 'italic')}
            data-preview={(tab.kind === 'file' && tab.preview) || undefined}
            data-testid="sortable-tab"
            data-tab-id={tab.id}
            data-tab-title={title}
            data-closes-on-middle-click={!tab.pinned && !editing}
            data-pinned={tab.pinned ? 'true' : 'false'}
            data-unsaved={isDirtyFileTab(tab) || undefined}
            data-tab-color={tab.color ?? undefined}
            data-active={isActive}
            data-dragging={isDragging}
            data-agent-activity-status={activityStatus}
            role="button"
            tabIndex={0}
            aria-roledescription="sortable"
            onClick={(event) => {
              if ((event.target as Element).closest('.tab-close')) return;
              actions.activateTab(group.id, tab.id);
            }}
            onDoubleClick={(event) => {
              if (editing || (event.target as Element).closest('.tab-close')) return;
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
              if ((event.target as Element).closest('.tab-close')) return;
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
            <span className="tab-item-icon" aria-hidden="true">
              {tab.kind === 'chat' ? (
                <AgentIcon agent={agent} size={12} />
              ) : tab.kind === 'terminal' ? (
                tab.agent ? (
                  <AgentIcon agent={tab.agent} size={12} />
                ) : (
                  <SquareTerminal />
                )
              ) : tab.gitView ? (
                tab.gitView.kind === 'graph' ? (
                  <GitGraph />
                ) : (
                  <FileDiff />
                )
              ) : (
                <FileTypeIcon path={tab.path} className="size-3.5" />
              )}
            </span>
            {rename ? (
              <Input surface="plain"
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
                <span className="tab-item-label">{title}</span>
                {tab.color ? (
                  <span
                    data-tab-color-dot=""
                    className="mr-1.5 size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: tab.color }}
                    aria-hidden="true"
                  />
                ) : null}
                <Button variant="plain"
                  type="button"
                  className="tab-close"
                  data-tab-close-button="true"
                  tooltip={!menuOpen && !dnd.drag && '关闭选项卡'}
                  shortcut={isMyGo() && isActive && shell.activeGroupId === group.id ? 'close-tab' : undefined}
                  aria-label={`关闭选项卡 ${title}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.closeTab(group.id, tab.id);
                  }}
                >
                  {tab.pinned ? <Pin className="tab-close-pin" /> : null}
                  {isDirtyFileTab(tab) ? (
                    <span className="tab-close-dirty size-2 rounded-full bg-current" aria-label="未保存" />
                  ) : null}
                  <X className="tab-close-x" />
                </Button>
              </>
            )}
          </div>
          {isDropAfter ? <span className="tab-drop-line" data-side="after" /> : null}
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
  { value: '#3b82f6', label: '蓝色' },
  { value: '#a855f7', label: '紫色' },
  { value: '#ec4899', label: '粉色' },
  { value: '#ef4444', label: '红色' },
  { value: '#f97316', label: '橙色' },
  { value: '#eab308', label: '黄色' },
  { value: '#22c55e', label: '绿色' },
  { value: '#14b8a6', label: '青色' },
  { value: '#9ca3af', label: '灰色' },
] as const;

function TabColorPicker({ color, onSelect }: { color: string | null; onSelect: (color: string | null) => void }) {
  const [highlight, setHighlight] = useState<string | null>(null);
  const label = highlight ?? TAB_COLORS.find((entry) => entry.value && entry.value === color)?.label;
  return (
    <ContextMenuPrimitive.Group className="w-0 min-w-full px-2.5 pt-1.5 pb-1">
      <ContextMenuPrimitive.Label className="text-2xs text-muted-foreground mb-1 flex justify-between gap-2 font-semibold">
        标签页颜色 <span className="truncate font-medium">{label}</span>
      </ContextMenuPrimitive.Label>
      <ContextMenuPrimitive.RadioGroup
        value={color ?? ''}
        onValueChange={(value) => onSelect(value || null)}
        className="-mx-1 flex h-[26px] scrollbar-none items-center gap-2 overflow-x-auto px-1"
        data-tab-color-track=""
      >
        {TAB_COLORS.map(({ value, label: name }) => (
          <ContextMenuPrimitive.RadioItem
            key={name}
            value={value ?? ''}
            aria-label={name}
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
  const { labels: { 'rename-tab': renameTabShortcut, 'close-tab': closeTabShortcut, 'close-editors': closeEditorsShortcut } } = useKeyboardBindings();
  const itemClass = 'tab-context-item';
  const divider = <ContextMenuPrimitive.Separator className="tab-context-separator" />;
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        aria-label="标签页菜单"
        className="tab-context-menu tab-context-positioned"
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
                  sessionId: tab.session.sourceSessionId ?? '',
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
        {shell.paneCount > 1 ? (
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

function BulkTabCloseDialog({ kind }: { kind: 'others' | 'editors' }) {
  const { actions } = useShell();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) actions.resolveBulkTabClose(false);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content className="work-dialog fixed top-1/2 left-1/2 z-[101] flex w-[calc(100%-2rem)] max-w-sm -translate-1/2 flex-col gap-4 p-4">
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-sm font-semibold">
              {kind === 'editors' ? '关闭所有编辑器标签页？' : '关闭其他标签页？'}
            </Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">
              固定标签页、运行中和有排队消息的聊天会保留。未保存的文件会逐一询问。
              {kind === 'others' ? '其他终端中的进程会停止。' : null}
            </Dialog.Description>
          </div>
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button" size="sm" variant="outline">
                取消
              </Button>
            </Dialog.Close>
            <Button type="button" size="sm" variant="destructive" onClick={() => actions.resolveBulkTabClose(true)}>
              关闭标签页
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PinnedTabCloseDialog({ title }: { title: string }) {
  const { actions } = useShell();
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) actions.cancelClosePinnedTab();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
        <Dialog.Content
          className="work-dialog fixed top-1/2 left-1/2 z-[101] flex w-[calc(100%-2rem)] max-w-sm -translate-1/2 flex-col gap-4 p-4"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            closeRef.current?.focus();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Dialog.Title className="text-sm font-semibold">关闭固定标签页？</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">此标签页已固定。确定要关闭吗？</Dialog.Description>
          </div>
          <p className="truncate text-xs font-medium" ref={titleOnOverflow(title)}>
            {title}
          </p>
          <label className="text-muted-foreground flex items-center gap-2 text-xs">
            <Checkbox checked={dontAskAgain} onCheckedChange={(checked) => setDontAskAgain(checked === true)} />
            不再提示关闭固定标签页
          </label>
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button" size="sm" variant="outline">
                取消
              </Button>
            </Dialog.Close>
            <Button
              ref={closeRef}
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => actions.confirmClosePinnedTab(dontAskAgain)}
            >
              关闭
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type MenuState = { x: number; y: number; trigger?: HTMLButtonElement };

function PaneContextMenu({
  group,
  menu,
  onClose,
  onAddCommand,
}: {
  group: WorkbenchGroup;
  menu: MenuState;
  onClose: () => void;
  onAddCommand: () => void;
}) {
  const { shell, actions } = useShell();
  const menuRef = useRef<HTMLDivElement>(null);
  const isExpanded = shell.expandedGroupId === group.id;
  const { labels: { 'split-right': splitRightShortcut, 'split-down': splitDownShortcut, 'expand-pane': expandPaneShortcut } } = useKeyboardBindings();
  const hasMultiplePanes = shell.paneCount > 1;
  const moveBlockReason = !isMyGo() ? '请在桌面应用中移动分组' : groupWindowMoveBlockReason(group);
  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    first?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && (menuRef.current?.contains(event.target) || menu.trigger?.contains(event.target)))
        return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        menu.trigger?.focus({ preventScroll: true });
      }
    };
    const onDismiss = () => onClose();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [menu.trigger, onClose]);

  const left = typeof window === 'undefined' ? menu.x : Math.max(8, Math.min(menu.x, window.innerWidth - 196));
  const top = typeof window === 'undefined' ? menu.y : Math.min(menu.y, Math.max(8, window.innerHeight - 380));

  const content = (
    <>
      <Button variant="plain"
        type="button"
        role="menuitem"
        data-pane-menu-item="add-command"
        className="tab-context-item"
        onClick={() => {
          onClose();
          onAddCommand();
        }}
      >
        <Plus />
        添加快捷命令…
      </Button>
      <div className="tab-context-separator" role="separator" />
      <Button variant="plain"
        type="button"
        role="menuitem"
        data-pane-menu-item="move-group-new-window"
        className="tab-context-item disabled:pointer-events-auto disabled:cursor-not-allowed"
        disabled={Boolean(moveBlockReason)}
        tooltip={moveBlockReason}
        onClick={() => {
          onClose();
          void actions.moveGroupToNewWindow(group.id);
        }}
      >
        <SquareArrowOutUpRight />
        将分组移至新窗口
      </Button>
      {menu.trigger ? null : (
        <>
          <div className="tab-context-separator" role="separator" />
          <Button variant="plain"
            type="button"
            role="menuitem"
            className="tab-context-item"
            onClick={() => {
              onClose();
              actions.createTab(group.id);
            }}
          >
            <Plus />
            新标签页
          </Button>
          <Button variant="plain"
            type="button"
            role="menuitem"
            className="tab-context-item"
            onClick={() => {
              onClose();
              actions.splitGroup(group.id, 'row');
            }}
          >
            <Columns2 />
            向右拆分
            <span className="tab-context-shortcut">{splitRightShortcut}</span>
          </Button>
          <Button variant="plain"
            type="button"
            role="menuitem"
            className="tab-context-item"
            onClick={() => {
              onClose();
              actions.splitGroup(group.id, 'column');
            }}
          >
            <Rows2 />
            向下拆分
            <span className="tab-context-shortcut">{splitDownShortcut}</span>
          </Button>
          {hasMultiplePanes || isExpanded ? (
            <Button variant="plain"
              type="button"
              role="menuitem"
              className="tab-context-item"
              onClick={() => {
                onClose();
                actions.toggleExpandGroup(group.id);
              }}
            >
              {isExpanded ? <Minimize2 /> : <Maximize2 />}
              {isExpanded ? '还原窗格' : '展开窗格'}
              <span className="tab-context-shortcut">{expandPaneShortcut}</span>
            </Button>
          ) : null}
        </>
      )}
      {!menu.trigger || hasMultiplePanes ? (
        <>
          <div className="tab-context-separator" role="separator" />
          <Button variant="plain"
            type="button"
            role="menuitem"
            className="tab-context-item"
            data-destructive={menu.trigger ? '' : undefined}
            disabled={!hasMultiplePanes}
            onClick={() => {
              onClose();
              actions.closePane(group.id);
            }}
          >
            {menu.trigger ? <X /> : <Trash2 />}
            {menu.trigger ? '关闭拆分窗格' : '关闭窗格'}
          </Button>
        </>
      ) : null}
    </>
  );

  return createPortal(
    <div
      ref={menuRef}
      className="tab-context-menu"
      role="menu"
      aria-label="窗格菜单"
      style={{ left: `${left}px`, top: `${top}px` }}
      onKeyDown={(event) => {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        if (buttons.length === 0) return;
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          buttons[(index + 1) % buttons.length]?.focus();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          buttons[(index - 1 + buttons.length) % buttons.length]?.focus();
        } else if (event.key === 'Home') {
          event.preventDefault();
          buttons[0]?.focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          buttons[buttons.length - 1]?.focus();
        }
      }}
    >
      {content}
    </div>,
    document.body,
  );
}

function NewTabMenuButton({ groupId }: { groupId: string }) {
  const [open, setOpen] = useState(false);
  const escapedRef = useRef(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="plain" type="button" className="workbench-add-tab" aria-label="新标签页" tooltip tooltipSide="bottom">
          <Plus />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        tone="menu"
        className="w-72 max-w-[calc(100vw-1rem)] rounded-lg p-1 shadow-floating"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={() => {
          escapedRef.current = true;
        }}
        onCloseAutoFocus={(event) => {
          if (!escapedRef.current) event.preventDefault();
          escapedRef.current = false;
        }}
      >
        <NewTabMenu groupId={groupId} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

const outerEdges = { top: true, right: true, bottom: true, left: true };
type PaneEdges = typeof outerEdges;

function GroupView({ group, edges }: { group: WorkbenchGroup; edges: PaneEdges }) {
  const { shell, actions } = useShell();
  const dnd = useWorkbenchDnd();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [addCommandOpen, setAddCommandOpen] = useState(false);
  const { project } = useProjectQuickCommands();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const isActiveGroup = shell.activeGroupId === group.id;
  const isExpanded = shell.expandedGroupId === group.id;
  const activeTab = group.tabs.find((tab) => tab.id === group.activeTabId) ?? group.tabs[0];
  const activeTabId = activeTab?.id;

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !activeTabId) return;
    const slot = scroller.querySelector<HTMLElement>(`[data-tab-slot-id="${CSS.escape(activeTabId)}"]`);
    if (!slot) return;
    const revealActiveTab = () => {
      const left = slot.offsetLeft;
      const right = left + slot.offsetWidth;
      if (left < scroller.scrollLeft) scroller.scrollLeft = left;
      else if (right > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = right - scroller.clientWidth;
    };
    revealActiveTab();
    // Opening a sidebar can clip the current tab without changing the selection.
    const observer = new ResizeObserver(revealActiveTab);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [activeTabId, group.tabs.length]);

  const dropEnd = dnd.drag?.targetGroupId === group.id && dnd.drag.mode === 'end';
  const splitSide = dnd.drag?.targetGroupId === group.id ? splitOverlaySide(dnd.drag.mode) : null;

  const openPaneMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const trigger = event.currentTarget;
    const rect = trigger.getBoundingClientRect();
    setMenu((current) => (current?.trigger === trigger ? null : { x: rect.right - 188, y: rect.bottom + 4, trigger }));
  };

  return (
    <div
      className="workbench-pane"
      data-tab-group-id={group.id}
      data-active-group={isActiveGroup ? '' : undefined}
      data-active-kind={activeTab?.kind ?? 'landing'}
      data-shell-top-strip={edges.top ? '' : undefined}
      onDragOverCapture={event=>{
        if(!hasFileDrag(event.dataTransfer) || (event.target instanceof Element&&event.target.closest('[data-terminal-pane],[data-native-chat-root]')))return;
        event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='copy';
      }}
      onDropCapture={event=>{
        if(!hasFileDrag(event.dataTransfer) || (event.target instanceof Element&&event.target.closest('[data-terminal-pane],[data-native-chat-root]')))return;
        event.preventDefault();event.stopPropagation();
        const drag=readFileDrag(event.dataTransfer,JSON.stringify(fileScopeOf(shell.workspace)));
        if(!drag || shell.workspaceBusy){actions.notifyToast('当前工作区已变更，请重新拖入');return}
        const files=drag.rows.filter(row=>!row.directory&&!row.linked&&!row.symlink);
        if(files.length!==drag.rows.length)actions.notifyToast('编辑器只能打开文件，已跳过文件夹和链接');
        for(const file of files)actions.openFile(file.path,group.id,undefined,'permanent');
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
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (shell.activeGroupId !== group.id) actions.setActiveGroup(group.id);
        setMenu({ x: event.clientX, y: event.clientY });
      }}
    >
      {group.tabs.length > 0 ? (
        <div
          className="workbench-tab-strip @container/tab-strip"
          data-tab-group-strip-id={group.id}
          data-shell-top-strip={edges.top ? '' : undefined}
          data-worktree-id={shell.workspace.path || undefined}
          data-top-left={edges.top && edges.left ? '' : undefined}
          data-top-right={edges.top && edges.right ? '' : undefined}
        >
          <div className="workbench-tabbar">
            <div className="workbench-tab-main">
              <div className="workbench-tab-cluster">
                <div
                  ref={scrollerRef}
                  className="workbench-tab-scroller"
                  data-tab-strip-scroller=""
                  data-drop-end={dropEnd ? 'true' : undefined}
                >
                  {group.tabs.map((tab) => (
                    <TabItem key={tab.id} group={group} tab={tab} isActive={tab.id === group.activeTabId} />
                  ))}
                </div>
              </div>
            </div>
            <NewTabMenuButton groupId={group.id} />
            <QuickCommandStrip group={group} focused={isActiveGroup} />
            <div className="workbench-strip-actions">
              <Button variant="plain"
                type="button"
                className="workbench-strip-btn workbench-mobile-sidebar-btn"
                aria-label="显示工作区侧边栏" shortcut="toggle-left" tooltipSide="bottom"
                onClick={() => {
                  actions.setSidebarOpen(true);
                  actions.revealActiveWorkspace();
                }}
              >
                <PanelLeft />
              </Button>
              <Button variant="plain"
                type="button"
                className="workbench-strip-btn workbench-mobile-theme-btn"
                tooltip tooltipSide="bottom" aria-label={shell.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
                onClick={actions.toggleTheme}
              >
                {shell.theme === 'dark' ? <Sun /> : <Moon />}
              </Button>
              {shell.paneCount > 1 ? (
                <Button variant="plain"
                  type="button"
                  className="workbench-strip-btn"
                  shortcut="expand-pane" tooltipSide="bottom" aria-label={isExpanded ? '还原窗格' : '展开窗格'}
                  onClick={() => actions.toggleExpandGroup(group.id)}
                >
                  {isExpanded ? <Minimize2 /> : <Maximize2 />}
                </Button>
              ) : null}
              <Button variant="plain"
                type="button"
                className="workbench-strip-btn"
                aria-label="窗格操作" tooltip tooltipSide="bottom"
                aria-haspopup="menu"
                aria-expanded={Boolean(menu?.trigger)}
                onClick={openPaneMenu}
              >
                <Ellipsis />
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      <div
        className="workbench-tab-body"
        data-tab-group-body-id={group.id}
        data-worktree-id={shell.workspace.path || undefined}
        data-edge-top={edges.top || undefined}
        data-edge-right={edges.right || undefined}
        data-edge-bottom={edges.bottom || undefined}
        data-edge-left={edges.left || undefined}
      >
        {!activeTab ? (
          <SplitPaneLanding groupId={group.id} autoFocus={isActiveGroup} />
        ) : activeTab.kind === 'chat' ? (
          <BoundChat key={activeTab.id} groupId={group.id} tabId={activeTab.id}>
            <ChatPane />
          </BoundChat>
        ) : activeTab.kind === 'terminal' ? (
          <TerminalTab key={activeTab.id} groupId={group.id} tab={activeTab} />
        ) : activeTab.gitView ? (
          <GitReviewPane key={activeTab.id} groupId={group.id} tab={activeTab} view={activeTab.gitView} />
        ) : (
          <FilePane key={activeTab.id} groupId={group.id} tab={activeTab} />
        )}
      </div>
      {splitSide ? <div className="tab-split-overlay" data-side={splitSide} aria-hidden="true" /> : null}
      {menu ? (
        <PaneContextMenu group={group} menu={menu} onClose={closeMenu} onAddCommand={() => setAddCommandOpen(true)} />
      ) : null}
      {addCommandOpen && (
        <QuickCommandDialog current={{ action: 'add' }} project={project} close={() => setAddCommandOpen(false)} />
      )}
    </div>
  );
}

function SplitView({ node, edges }: { node: Extract<WorkbenchNode, { kind: 'split' }>; edges: PaneEdges }) {
  const { actions } = useShell();
  const row = node.direction === 'row';

  return (
    <div className="workbench-split" data-direction={node.direction} data-split-id={node.id} data-split-ratio={node.ratio}>
      <div className="workbench-split-child" style={{ flex: node.ratio }}>
        <WorkbenchNodeView node={node.first} edges={{ ...edges, [row ? 'right' : 'bottom']: false }} />
      </div>
      <SplitHandle direction={node.direction} ratio={node.ratio} onResize={(ratio) => actions.setSplitRatio(node.id, ratio)} />
      <div className="workbench-split-child" style={{ flex: 1 - node.ratio }}>
        <WorkbenchNodeView node={node.second} edges={{ ...edges, [row ? 'left' : 'top']: false }} />
      </div>
    </div>
  );
}

function WorkbenchNodeView({ node, edges }: { node: WorkbenchNode; edges: PaneEdges }) {
  if (node.kind === 'group') return <GroupView group={node.group} edges={edges} />;
  return <SplitView node={node} edges={edges} />;
}

export function WorkbenchSurface({ landing }: { landing: ReactNode }) {
  const { shell, actions } = useShell();
  const narrowViewport = useIsNarrowViewport();
  const [drag, setDrag] = useState<DragState | null>(null);
  const belowHeader = !shell.sidebarOpen && !narrowViewport;
  const [quickOpen, setQuickOpen] = useState(false);
  const connectedToRightSidebar = shell.rightSidebarOpen;
  const expandedGroup = shell.expandedGroupId ? findGroupInNode(shell.root, shell.expandedGroupId) : null;

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const action = shortcutAction(event);
      if (!action || shell.settingsOpen || shell.pinnedTabClose || shell.runningTabClose || shell.dirtyFileClose ||
        shell.bulkTabClose || shortcutCovered() || terminalOwnsShortcut(event, action)) return;
      const target = event.target instanceof Element ? event.target : null;
      const paneTarget = target?.closest('[data-native-chat-prompt-editor], .xterm, .monaco-editor textarea.inputarea, [data-markdown-editor]');
      if (action === 'save' && isMyGo()) {
        const group = findGroupInNode(shell.root, shell.activeGroupId);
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
      const group = findGroupInNode(shell.root, shell.activeGroupId);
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
        const groups = flattenGroups(shell.root);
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
        if (shortcut === 'new-tab') return actions.openTerminalTab({ groupId: group.id });
        actions.createTab(group.id);
        focusPaneComposer(group.id);
        return;
      }
      if (shortcut === 'move-tab-left' || shortcut === 'move-tab-right') {
        if (!tab) return;
        event.preventDefault();
        const left = shortcut === 'move-tab-left';
        const adjacent = group.tabs[group.tabs.indexOf(tab) + (left ? -1 : 1)];
        if (adjacent && !!adjacent.pinned === !!tab.pinned) {
          actions.moveTab(group.id, tab.id, group.id, adjacent.id, left ? 'before' : 'after');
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
        if (tab?.kind === 'terminal') actions.splitTerminalPane(group.id, tab.id, tab.activePaneId, direction);
        else actions.splitGroup(group.id, direction);
      }
    };
    return listenForWorkbenchKeys(handleKey);
  }, [
    actions,
    shell.paneCount,
    shell.workspace.path,
    shell.workspaceBusy,
    shell.activeGroupId,
    shell.bulkTabClose,
    shell.dirtyFileClose,
    shell.pinnedTabClose,
    shell.runningTabClose,
    shell.root,
    shell.settingsOpen,
  ]);

  const startDrag = useMemo<WorkbenchDnd['startDrag']>(
    () => (event, info) => {
      if (event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest('.tab-close')) return;
      const startX = event.clientX;
      const startY = event.clientY;
      let active = false;
      const previousUserSelect = document.body.style.userSelect;

      function cleanup() {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKeyDown);
        document.body.style.userSelect = previousUserSelect;
      }

      function onMove(moveEvent: PointerEvent) {
        if (!active) {
          if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
          active = true;
          document.body.style.userSelect = 'none';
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
        if (target.mode === 'before' || target.mode === 'after') {
          actions.moveTab(info.sourceGroupId, info.tabId, target.targetGroupId, target.targetTabId, target.mode);
        } else if (target.mode === 'end') {
          actions.moveTab(info.sourceGroupId, info.tabId, target.targetGroupId, null);
        } else if (target.mode === 'split-left') {
          actions.splitGroupWithTab(info.sourceGroupId, info.tabId, target.targetGroupId, 'row', 'before');
        } else if (target.mode === 'split-right') {
          actions.splitGroupWithTab(info.sourceGroupId, info.tabId, target.targetGroupId, 'row', 'after');
        } else if (target.mode === 'split-top') {
          actions.splitGroupWithTab(info.sourceGroupId, info.tabId, target.targetGroupId, 'column', 'before');
        } else if (target.mode === 'split-bottom') {
          actions.splitGroupWithTab(info.sourceGroupId, info.tabId, target.targetGroupId, 'column', 'after');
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
      <div className="workspace-page-column" data-app-page-column="" data-landing={shell.workspaceView !== 'workspace' || undefined}>
        <div
          className="workbench-root"
          data-workbench-root=""
          data-right-sidebar-closed={!shell.rightSidebarOpen ? '' : undefined}
        >
          <WorkbenchDragContext.Provider value={dnd}>
            {shell.workspaceView === 'workspace' ? (
              expandedGroup ? (
                <GroupView group={expandedGroup} edges={outerEdges} />
              ) : (
                <WorkbenchNodeView node={shell.root} edges={outerEdges} />
              )
            ) : shell.workspaceView === 'starting' ? null : (
              landing
            )}
          </WorkbenchDragContext.Provider>
        </div>
      </div>
      {!shell.rightSidebarOpen && shell.workspaceView === 'workspace' ? (
        <Button variant="plain"
          type="button"
          className="workbench-floating-right-toggle"
          aria-label="切换右侧边栏"
          shortcut="toggle-right" tooltipSide="bottom"
          aria-expanded={false}
          onClick={actions.toggleRightSidebar}
        >
          <RightPanelGlyph />
        </Button>
      ) : null}
      {quickOpen && <QuickOpen key={shell.workspace.path} close={() => setQuickOpen(false)} />}
      <RecentTabSwitcher />
      {shell.pinnedTabClose ? <PinnedTabCloseDialog key={shell.pinnedTabClose.tabId} title={shell.pinnedTabClose.title} /> : null}
      {shell.runningTabClose ? (
        <RunningCloseDialog
          kind={shell.runningTabClose.kind}
          title={shell.runningTabClose.title}
          resolve={(confirm, skip) => {
            if (shell.runningTabClose) actions.resolveRunningTabClose(shell.runningTabClose, confirm, skip);
          }}
        />
      ) : null}
      {shell.dirtyFileClose ? <UnsavedFileDialog request={shell.dirtyFileClose} resolve={actions.resolveDirtyFileClose} /> : null}
      {shell.bulkTabClose ? <BulkTabCloseDialog kind={shell.bulkTabClose.kind} /> : null}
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
                {drag.kind === 'chat' ? <AgentIcon agent={drag.agent} size={12} /> : <FileText className="size-3" />}
              </span>
              <span className="truncate">{drag.title}</span>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
