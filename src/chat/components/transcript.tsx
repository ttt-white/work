import { useChatExtension } from './chat-extension';
import { AgentIcon } from './AgentIcon';
import { projectNameFor } from '@/chat/lib/sidebar-projects';
import { focusChatComposer } from '@/chat/lib/message-reveal';
import { getPlugins, requestPlugin, usePlugins } from '../plugins/client';
import { desktopDraft, desktopDraftTargets } from '../plugins/desktop-draft';
import { chatCommands } from '../plugins/model';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Puzzle,
  Code2,
  FolderGit2,
  GitBranch,
  ScanSearch,
  Wrench,
  Columns2,
  Copy,
  ExternalLink,
  GitFork,
  History,
  MessageSquarePlus,
  Quote,
  Reply,
  Rows2,
  Search,
  X,
} from 'lucide-react';

import { ContextMenu, copyTextToClipboard, type ContextMenuItem, type ContextMenuState } from '@/chat/components/context-menu';
import { agentLabel } from '@/chat/components/option-copy';
import { formatNativeChatQuote } from '@/chat/lib/quote';
import { useKeyboardBindings } from '@/chat/lib/use-keyboard-bindings';
import { useChat, useShellActions } from '@/chat/store';
import type { ChatMessage } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';

// A restored conversation should paint as soon as its local module arrives.
// Waiting for a Suspense reveal added a full extra retry interval on WebKit.
type TranscriptModule = typeof import('./transcript-content');
let loadedTranscript: TranscriptModule | undefined;
function useTranscriptContent(active: boolean) {
  const [content, setContent] = useState(() => loadedTranscript);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active || content || failed) return;
    let mounted = true;
    void import('./transcript-content').then(
      (module) => {
        loadedTranscript = module;
        if (mounted) setContent(module);
      },
      () => {
        if (mounted) setFailed(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [active, content, failed]);
  return { TranscriptContent: content?.default, failed, retry: () => setFailed(false) };
}

function EmptyState() {
  const { state, actions } = useChat();
  const extension = useChatExtension();
  const agent = state.pendingSwitch ?? state.activeAgent;
  const name = extension?.title ?? agentLabel(agent);
  const project = projectNameFor(state.workspace.path, state.workspace.recent);
  const starters = [
    { label: '了解这个项目', icon: Code2, prompt: '请梳理这个项目的目录结构、技术栈和主要入口，帮我快速了解代码。' },
    { label: '检查代码问题', icon: ScanSearch, prompt: '请检查当前工作区的代码改动，找出潜在问题并说明原因，先不要修改文件。' },
    {
      label: '规划下一步修改',
      icon: Wrench,
      prompt: '我想在这个项目中完成一项修改。请先了解项目，然后和我确认目标并制定实施计划。',
    },
  ];
  return (
    <div className="native-chat-empty-state @container/chat-start h-full min-h-0 w-full overflow-hidden">
      <div
        tabIndex={-1}
        className="scrollbar-sleek flex h-full min-h-0 w-full flex-col justify-center-safe overflow-y-auto focus-visible:outline-none"
      >
        <div className="native-chat-empty-state-content native-chat-start shrink-0">
          <div className="native-chat-empty-state-icon native-chat-start-icon" aria-hidden="true">
            {extension ? <Puzzle className="size-6" /> : <AgentIcon agent={agent} size={28} />}
          </div>
          {!extension && project && (
            <div className="native-chat-start-context">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <FolderGit2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{project}</span>
              </span>
              {state.workspace.branch && (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{state.workspace.branch}</span>
                </span>
              )}
            </div>
          )}
          <h2 className="text-chat-foreground-strong text-2xl leading-tight font-semibold tracking-tight">开始与 {name} 聊天</h2>
          <p className="text-chat-foreground-faint max-w-sm text-[0.8125rem] leading-relaxed text-pretty">
            {extension ? '选择资料范围，输入问题，回答将附带可核对的来源。' : <>让 {name} 检查代码、解释输出或进行修改</>}
          </p>
          {!extension && (
            <div className="native-chat-starters" role="group" aria-label="开始一项任务">
              {starters.map(({ label, icon: Icon, prompt }) => (
                <Button
                  key={label}
                  variant="plain"
                  type="button"
                  className="native-chat-starter"
                  data-chat-starter=""
                  disabled={state.draft.trim().length > 0}
                  onClick={(event) => {
                    actions.setDraft(prompt);
                    focusChatComposer(event.currentTarget);
                  }}
                >
                  <Icon aria-hidden="true" />
                  <span>{label}</span>
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RewindConfirmDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelRefCallback = useRef(onCancel);
  useLayoutEffect(() => {
    cancelRefCallback.current = onCancel;
  }, [onCancel]);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelRefCallback.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/35 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="native-chat-rewind-title"
        aria-describedby="native-chat-rewind-description"
        className="work-dialog w-full max-w-[calc(100vw-2rem)] p-4 sm:max-w-[420px]"
      >
        <h2 id="native-chat-rewind-title" className="text-base font-semibold">
          回溯到此处？
        </h2>
        <p id="native-chat-rewind-description" className="text-muted-foreground mt-2 text-sm leading-5">
          此消息及之后的所有内容都将被丢弃。此消息会回到输入框，你可以编辑后重新发送。
        </p>
        <span className="border-border/70 bg-muted/20 mt-4 flex cursor-not-allowed items-start gap-3 rounded-lg border px-3 py-2.5 opacity-60">
          <Checkbox checked={false} disabled className="mt-0.5" aria-label="同时回溯工作区文件" />
          <span className="min-w-0 flex-1">
            <span className="text-foreground block text-sm font-medium">同时回溯工作区文件</span>
            <span className="text-muted-foreground mt-0.5 block text-xs leading-relaxed">此消息没有已保存的文件快照。</span>
          </span>
        </span>
        <div className="mt-4 flex justify-end gap-2">
          <Button ref={cancelRef} type="button" variant="outline" size="sm" onClick={onCancel}>
            取消
          </Button>
          <Button type="button" size="sm" onClick={onConfirm}>
            回溯
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const IS_MAC_PLATFORM = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
const CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH = 256 * 1024;

function opensNativeEditableMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const textControl = target.closest<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (textControl) return !textControl.disabled && !textControl.readOnly;
  let element: HTMLElement | null = target instanceof HTMLElement ? target : target.parentElement;
  while (element) {
    if (element.getAttribute('contenteditable') === 'false') return false;
    if (element.isContentEditable) return true;
    element = element.parentElement;
  }
  return false;
}

// Native menus act on what was pressed, so a selection the press missed is not offered.
function menuPointMissesSelection(x: number, y: number): boolean {
  const selection = window.getSelection();
  const caret = document.caretPositionFromPoint?.(x, y);
  const node = caret?.offsetNode;
  if (!caret || !selection?.rangeCount || node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
    return false;
  }
  return !selection.getRangeAt(0).isPointInRange(caret.offsetNode, caret.offset);
}

function toCodeClipboardText(text: string): string {
  return typeof navigator !== 'undefined' &&
    /Windows/i.test(navigator.userAgent) &&
    text.length <= CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH
    ? text.replace(/\r?\n/g, '\r\n')
    : text;
}

export function Transcript() {
  const extension = useChatExtension();
  const {
    labels: { 'split-right': splitRightShortcut, 'split-down': splitDownShortcut, 'close-tab': closeTabShortcut },
  } = useKeyboardBindings();
  const { state, actions } = useChat();
  const shellActions = useShellActions();
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const findBarRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<Element | null>(null);
  const requestFindFocus = useRef(false);
  const { findOpen, messages } = state;
  const hasTranscript = messages.length > 0 || state.queue.some((item) => item.failure) || state.configWarnings.length > 0;
  const { TranscriptContent, failed, retry } = useTranscriptContent(hasTranscript || findOpen);
  const openFind = useCallback(
    (previous: Element | null) => {
      if (findInputRef.current) {
        findInputRef.current.focus();
        findInputRef.current.select();
        return;
      }
      returnFocusRef.current = previous;
      requestFindFocus.current = true;
      actions.setFindOpen(true);
    },
    [actions],
  );
  const closeFind = useCallback(() => {
    const root = transcriptRef.current?.closest('[data-native-chat-root]');
    const active = root?.ownerDocument.activeElement;
    const previous = returnFocusRef.current;
    returnFocusRef.current = null;
    requestFindFocus.current = false;
    actions.setFindOpen(false);
    if (!root || (active && active !== root.ownerDocument.body && !findBarRef.current?.contains(active))) return;
    if (
      previous instanceof HTMLElement &&
      previous.isConnected &&
      root.contains(previous) &&
      !previous.closest('[hidden], [inert]')
    ) {
      previous.focus({ preventScroll: true });
    } else focusChatComposer(root);
  }, [actions]);
  const [rewindTarget, setRewindTarget] = useState<string | null>(null);
  useEffect(() => {
    const root = transcriptRef.current?.closest('[data-native-chat-root]');
    if (!root) return;
    const onKeyDown = (event: Event) => {
      if (
        !(event instanceof KeyboardEvent) ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        menu ||
        rewindTarget
      )
        return;
      if (event.key === 'Escape' && findOpen) {
        if (
          event.target instanceof Element &&
          event.target.closest('[aria-expanded="true"]:is(input, textarea, [contenteditable]), [role="dialog"], [role="menu"]')
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        closeFind();
      } else if (
        (IS_MAC_PLATFORM ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) openFind(root.ownerDocument.activeElement);
      }
    };
    root.addEventListener('keydown', onKeyDown, true);
    return () => root.removeEventListener('keydown', onKeyDown, true);
  }, [closeFind, findOpen, menu, openFind, rewindTarget]);
  const startReply = (message: ChatMessage) => {
    if (!message.markdown) return;
    actions.setReplyTarget({
      messageId: message.id,
      author: message.role === 'assistant' ? 'agent' : 'user',
      excerpt: message.markdown,
      ...(message.role === 'assistant' && message.agent ? { agentLabel: agentLabel(message.agent) } : {}),
    });
    focusChatComposer(transcriptRef.current);
  };

  const requestRewind = useCallback(
    (messageId: string) => {
      if (state.isWorking || state.isStopping) return;
      setRewindTarget(messageId);
    },
    [state.isWorking, state.isStopping],
  );

  const { snapshot: pluginSnapshot } = usePlugins();
  const openTranscriptMenu = (event: React.MouseEvent<HTMLElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      !target ||
      !event.currentTarget.contains(target) ||
      target.closest('[data-native-chat-find-bar], [data-file-action-link]')
    )
      return;
    event.stopPropagation();
    if (opensNativeEditableMenu(event.target)) return;
    event.preventDefault();
    const container = event.currentTarget;
    const selection = window.getSelection();
    const hasSelection =
      selection &&
      !selection.isCollapsed &&
      selection.anchorNode &&
      selection.focusNode &&
      container.contains(selection.anchorNode) &&
      container.contains(selection.focusNode);
    const rawSelected = hasSelection ? selection.toString() : '';
    const missesSelection = rawSelected !== '' && menuPointMissesSelection(event.clientX, event.clientY);
    if (missesSelection && selection) {
      selection.removeAllRanges();
    }
    const selected = missesSelection ? '' : rawSelected;
    const anchorElement =
      selection?.anchorNode instanceof Element ? selection.anchorNode : (selection?.anchorNode?.parentElement ?? null);
    const focusElement =
      selection?.focusNode instanceof Element ? selection.focusNode : (selection?.focusNode?.parentElement ?? null);
    const quoteSource = anchorElement?.closest('[data-native-chat-quote-source]');
    const quotable =
      selected.trim() && quoteSource && focusElement?.closest('[data-native-chat-quote-source]') === quoteSource
        ? selected.trim()
        : '';
    const codeText =
      target?.closest('[data-native-chat-code-block]')?.querySelector('[data-native-chat-code-content]')?.textContent ?? '';
    const linkElement = target?.closest<HTMLAnchorElement>('a[href]');
    const linkHref = linkElement?.getAttribute('href') ?? '';
    const messageRow = target?.closest<HTMLElement>('[data-native-chat-message-id]');
    const messageId = messageRow?.getAttribute('data-native-chat-message-id') ?? '';
    const message = messageId ? messages.find((row) => row.id === messageId) : undefined;
    const messageText = message?.markdown ?? '';
    const rewindItemId = target?.closest('[data-native-chat-rewind-item]')?.getAttribute('data-native-chat-rewind-item') ?? '';
    const rewindBusy = state.isWorking || state.isStopping;
    const items: ContextMenuItem[] = [];
    if (selected.trim()) {
      items.push({
        id: 'copy-selection',
        label: '复制',
        icon: <Copy className="size-3.5" />,
        shortcut: /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘C' : 'Ctrl+C',
        onSelect: () => copyTextToClipboard(selected),
      });
    }
    if (quotable) {
      items.push({
        id: 'add-selection-to-chat',
        label: '添加到聊天',
        icon: <Quote className="size-3.5" />,
        onSelect: () => {
          actions.appendQuote(formatNativeChatQuote(quotable));
          focusChatComposer(transcriptRef.current);
        },
      });
    }
    const pluginText = selected.trim() || messageText;
    if (
      pluginText &&
      !message?.streaming &&
      pluginSnapshot?.project === state.workspace.path &&
      (!message?.sourceWorkspacePath || message.sourceWorkspacePath === state.workspace.path)
    ) {
      if (
        quotable &&
        selection?.rangeCount === 1 &&
        message?.role === 'assistant' &&
        quoteSource?.closest('[data-native-chat-message-id]') === messageRow &&
        new TextEncoder().encode(quotable).length <= 120 * 1024
      ) {
        for (const target of desktopDraftTargets(pluginSnapshot)) {
          items.push({
            id: 'desktop-draft:' + target.scope.key + ':' + target.panel,
            label: '作为测试草稿',
            description: target.name + ' · ' + target.scope.key,
            icon: <Puzzle className="size-3.5" />,
            onSelect: () => {
              const page = desktopDraft.stage(getPlugins(), target, quotable);
              if (page) requestPlugin({ kind: 'page', ...page });
            },
          });
        }
      }
      for (const { manifest, task } of chatCommands(pluginSnapshot)) {
        if (!task.messageAction) continue;
        items.push({
          id: 'plugin:' + manifest.key + ':' + task.id,
          label: task.title,
          icon: <Puzzle className="size-3.5" />,
          description: manifest.name,
          onSelect: () =>
            requestPlugin({
              kind: 'task',
              manifest,
              task,
              text: pluginText,
              message: true,
              groupId: state.groupId,
              project: state.workspace.path,
            }),
        });
      }
    }
    if (linkHref) {
      items.push({
        id: 'open-link',
        label: '打开链接',
        icon: <ExternalLink className="size-3.5" />,
        onSelect: () => window.open(linkHref, '_blank', 'noopener,noreferrer'),
      });
      items.push({
        id: 'copy-link',
        label: '复制链接',
        icon: <Copy className="size-3.5" />,
        onSelect: () => copyTextToClipboard(linkHref),
      });
    }
    if (codeText) {
      items.push({
        id: 'copy-code',
        label: '复制代码',
        icon: <Copy className="size-3.5" />,
        onSelect: () => copyTextToClipboard(toCodeClipboardText(codeText)),
      });
    }
    if (message && messageText) {
      items.push({
        id: 'copy-message',
        label: '复制消息',
        icon: <Copy className="size-3.5" />,
        onSelect: () => copyTextToClipboard(messageText),
      });
      items.push({
        id: 'reply',
        label: '回复',
        icon: <Reply className="size-3.5" />,
        onSelect: () => startReply(message),
      });
      if (message.role === 'assistant' && message.kind !== 'harness-switch') {
        items.push({
          id: 'fork',
          label: '从此回复创建分支',
          icon: <GitFork className="size-3.5" />,
          disabled: state.isWorking || state.isStopping,
          onSelect: () => actions.forkFromMessage(message.id),
        });
      }
    }
    if (rewindItemId) {
      items.push({
        id: 'rewind',
        label: '回溯到此处',
        icon: <History className="size-3.5" />,
        disabled: rewindBusy,
        description: rewindBusy ? '聊天空闲时可用' : undefined,
        onSelect: () => requestRewind(rewindItemId),
      });
    }
    const returnFocus = container.ownerDocument.activeElement;
    if (messages.some((message) => message.kind !== 'harness-switch' && message.markdown.trim())) {
      if (items.length) items.push({ id: 'handoff-separator', kind: 'separator' });
      items.push({
        id: 'handoff',
        label: '交接给智能体',
        icon: <MessageSquarePlus className="size-3.5" />,
        disabled: state.loadingHistory,
        onSelect: () => actions.requestHandoff(returnFocus instanceof HTMLElement ? returnFocus : container),
      });
    }
    if (items.length) items.push({ id: 'find-separator', kind: 'separator' });
    items.push({
      id: 'find',
      label: '在聊天中查找',
      icon: <Search className="size-3.5" />,
      shortcut: IS_MAC_PLATFORM ? '⌘F' : 'Ctrl+F',
      onSelect: () => openFind(returnFocus),
    });
    items.push(
      { id: 'pane-separator', kind: 'separator' },
      {
        id: 'split-right',
        disabled: !state.canSplit.row,
        label: '向右拆分',
        icon: <Columns2 className="size-3.5" />,
        shortcut: splitRightShortcut,
        onSelect: () => shellActions.splitGroup(state.groupId, 'row'),
      },
      {
        id: 'split-down',
        disabled: !state.canSplit.column,
        label: '向下拆分',
        icon: <Rows2 className="size-3.5" />,
        shortcut: splitDownShortcut,
        onSelect: () => shellActions.splitGroup(state.groupId, 'column'),
      },
    );
    if (state.paneCount > 1 || !state.tabPinned) {
      items.push(
        { id: 'close-separator', kind: 'separator' },
        {
          id: 'close-chat',
          label: state.paneCount > 1 && state.groupTabCount === 1 ? '关闭分栏' : '关闭标签页',
          icon: <X className="size-3.5" />,
          shortcut: closeTabShortcut,
          destructive: true,
          onSelect: () => shellActions.closeTab(state.groupId, state.tabId),
        },
      );
    }
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: extension
        ? items.filter((item) =>
            ['copy-selection', 'add-selection-to-chat', 'copy-code', 'copy-message', 'reply', 'find'].includes(item.id),
          )
        : items,
      label: message?.role === 'assistant' ? '回复菜单' : '消息菜单',
    });
  };

  return (
    <div
      ref={transcriptRef}
      className="relative flex min-h-0 flex-1 flex-col"
      onContextMenuCapture={openTranscriptMenu}
      onPointerDownCapture={(event) => {
        if ((event.button === 2 || (IS_MAC_PLATFORM && event.ctrlKey)) && !opensNativeEditableMenu(event.target)) {
          // Preserve selection on menu-opening presses; otherwise it collapses before contextmenu fires.
          event.preventDefault();
        }
      }}
    >
      {!hasTranscript && <EmptyState />}
      {(hasTranscript || findOpen) &&
        (TranscriptContent ? (
          <TranscriptContent
            transcriptRef={transcriptRef}
            requestRewind={requestRewind}
            closeFind={closeFind}
            findInputRef={findInputRef}
            findBarRef={findBarRef}
            requestFindFocus={requestFindFocus}
          />
        ) : failed ? (
          <Button variant="ghost" onClick={retry}>
            重新加载会话内容
          </Button>
        ) : hasTranscript ? (
          <div className="min-h-0 flex-1" aria-busy="true" />
        ) : null)}
      {menu ? <ContextMenu menu={menu} onClose={closeMenu} /> : null}
      {rewindTarget ? (
        <RewindConfirmDialog
          onCancel={() => setRewindTarget(null)}
          onConfirm={() => {
            const messageId = rewindTarget;
            setRewindTarget(null);
            actions.rewindTo(messageId);
            window.requestAnimationFrame(() => focusChatComposer(transcriptRef.current));
          }}
        />
      ) : null}
    </div>
  );
}
