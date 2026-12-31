import { usePluginAppearance } from '../../../plugins/appearance/appearance';
import { splitOptions } from '@/chat/shared/lib/pane-grid';
import { windowsHost, isRemote } from '../../../shared/lib/remote-window';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { TerminalSearch } from './terminal-search';
import { TerminalFileLinks } from './terminal-file-links';
import { FitAddon } from '@xterm/addon-fit';
import type { ITheme } from '@xterm/xterm';
import { Terminal } from '@/chat/features/terminal/lib/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  Copy,
  Play,
  Plus,
  ChevronRight,
  ClipboardPaste,
  Eraser,
  TextSelect,
  Search,
  MessageSquarePlus,
  MessagesSquare,
  Palette,
  RotateCcw,
  SquareSplitHorizontal,
  SquareSplitVertical,
  X,
} from 'lucide-react';
import { Channel, isMyGo } from 'mygo-runtime';
import * as ContextMenu from '@/chat/ui/context-menu';

import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { copyTextToClipboard } from '@/chat/shared/components/context-menu';
import { startTerminalHandoff, terminalPromptText } from '@/chat/features/terminal/lib/terminal-handoff';
import { createTerminalWriter } from '@/chat/features/terminal/lib/terminal-input';
import { absoluteFilePath, hasFileDrag, readFileDrag, terminalDropText } from '@/chat/features/workspace/lib/workspace-drag';
import { fileScopeOf } from '@/chat/features/files/lib/workspace-files';
import { QuickCommandDialog, useProjectQuickCommands } from '../../composer/components/quick-commands';
import { startShellCommand, terminalCommandLine } from '@/chat/features/composer/lib/quick-commands';
import { useShellFields, type TerminalPaneState } from '@/chat/store';
import { useKeyboardBindings } from '@/chat/shared/lib/use-keyboard-bindings';
import { defaultChords, scopedShortcut, shortcutAction, shortcutKey } from '@/chat/shared/lib/keyboard-bindings';
import { terminalOwnsShortcut, shortcutCovered } from '@/chat/shared/lib/workbench-shortcuts';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSubTrigger,
} from '@/chat/ui/dropdown-menu';
import { AppService, PluginService } from '@/mygo';

const writeTerminal = createTerminalWriter((ptyId, data) => AppService.terminalWrite(ptyId, data));

const LIGHT_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#1d1d1f',
  cursor: '#1d1d1f',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(0, 102, 214, 0.18)',
  black: '#18181b',
  red: '#dc2626',
  green: '#16a34a',
  yellow: '#ca8a04',
  blue: '#2563eb',
  magenta: '#9333ea',
  cyan: '#0891b2',
  white: '#e4e4e7',
  brightBlack: '#71717a',
  brightRed: '#ef4444',
  brightGreen: '#22c55e',
  brightYellow: '#eab308',
  brightBlue: '#3b82f6',
  brightMagenta: '#a855f7',
  brightCyan: '#06b6d4',
  brightWhite: '#fafafa',
};

const DARK_THEME: ITheme = {
  background: '#1c1c1e',
  foreground: '#f5f5f7',
  cursor: '#f5f5f7',
  cursorAccent: '#1c1c1e',
  selectionBackground: 'rgba(103, 177, 255, 0.25)',
  black: '#18181b',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e4e4e7',
  brightBlack: '#71717a',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#ffffff',
};

const BLACK_THEME: ITheme = {
  background: '#000000',
  foreground: '#f5f5f5',
  cursor: '#ffffff',
  cursorAccent: '#000000',
  selectionBackground: 'rgba(255, 255, 255, 0.22)',
  black: '#000000',
  red: '#ff6b6b',
  green: '#51cf66',
  yellow: '#ffd43b',
  blue: '#74c0fc',
  magenta: '#da77f2',
  cyan: '#66d9e8',
  white: '#f1f3f5',
  brightBlack: '#868e96',
  brightRed: '#ff8787',
  brightGreen: '#8ce99a',
  brightYellow: '#ffe066',
  brightBlue: '#a5d8ff',
  brightMagenta: '#eebefa',
  brightCyan: '#99e9f2',
  brightWhite: '#ffffff',
};

type TerminalThemeMode = 'app' | 'dark' | 'black' | 'light';

const TERMINAL_THEME_STORAGE_KEY = 'work-terminal-theme';

function readTerminalThemeMode(): TerminalThemeMode {
  if (typeof window === 'undefined') return 'app';
  try {
    const stored = window.localStorage.getItem(TERMINAL_THEME_STORAGE_KEY);
    return stored === 'dark' || stored === 'black' || stored === 'light' ? stored : 'app';
  } catch {
    return 'app';
  }
}

function terminalThemeFor(mode: Exclude<TerminalThemeMode, 'app'>): ITheme {
  if (mode === 'black') return BLACK_THEME;
  if (mode === 'dark') return DARK_THEME;
  return LIGHT_THEME;
}

function decodeBase64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function TerminalPane({
  groupId,
  tabId,
  pane: tab,
  active: isActive,
  renderPane,
}: {
  groupId: string;
  tabId: string;
  pane: TerminalPaneState;
  active: boolean;
  renderPane: (body: ReactNode, menu: ReactNode) => ReactNode;
}) {
  const { shell, actions } = useShellFields('theme', 'workspace', 'workspaceBusy', 'sessionHistory', 'grid');
  const allowed = splitOptions(shell.grid, groupId);
  const { labels, overrides, terminalFirst } = useKeyboardBindings();
  const { project, commands, run } = useProjectQuickCommands();
  const [addCommand, setAddCommand] = useState(false);
  const [selection, setSelection] = useState('');
  const [searching, setSearching] = useState(false);
  const paneRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  // A restored PTY already has its ID when the pane mounts. Register links
  // only after xterm has opened and supplied its DOM and buffer.
  const [openedTerminal, setOpenedTerminal] = useState<Terminal | null>(null);
  const ptyIdRef = useRef<string | null>(tab.ptyId);
  const syncLayoutRef = useRef<(() => void) | null>(null);
  const interruptStartup = useRef<(() => void) | null>(null);
  const status = isMyGo() ? tab.status : 'running';
  const [terminalThemeMode, setTerminalThemeMode] = useState<TerminalThemeMode>(readTerminalThemeMode);
  const [restartNonce, setRestartNonce] = useState(0);
  const plugin = usePluginAppearance();
  const fontFamily = plugin.font ?? 'ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, monospace';
  const resolvedMode = plugin.terminal?.mode ?? (terminalThemeMode === 'app' ? shell.theme : terminalThemeMode);
  const terminalColors = plugin.terminal?.colors;
  const terminalTheme = useMemo(() => {
    const base = terminalThemeFor(resolvedMode);
    return terminalColors ? { ...base, ...terminalColors } : base;
  }, [resolvedMode, terminalColors]);
  const record =
    tab.sessionId && tab.agent
      ? shell.sessionHistory.find(
          (item) =>
            !item.id.startsWith('live:') &&
            item.agent === tab.agent &&
            (item.projectPath || tab.workspacePath) === tab.workspacePath &&
            (item.id === tab.sessionId || (tab.agent === 'pi' && item.filePath === tab.sessionId)),
        )
      : undefined;
  const canHandOff = !!record?.messages.some((message) => message.text.trim());
  const handleTerminalThemeChange = (value: string) => {
    if (value !== 'app' && value !== 'dark' && value !== 'black' && value !== 'light') return;
    plugin.terminal?.clear();
    setTerminalThemeMode(value);
    try {
      window.localStorage.setItem(TERMINAL_THEME_STORAGE_KEY, value);
    } catch {
      // Storage can be unavailable in a restricted preview; the current pane still updates.
    }
  };

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const term = new Terminal({
      cursorBlink: !motion.matches,
      fontFamily,
      fontSize: 14,
      minimumContrastRatio: 4.5,
      lineHeight: 1,
      scrollback: 5000,
      theme: terminalTheme,
      allowProposedApi: true,
      // Disable xterm’s built-in browser prompt before the scoped link handler mounts.
      linkHandler: { activate: () => {} },
    });
    const fit = new FitAddon();
    const followMotion = () => {
      term.options.cursorBlink = !motion.matches;
    };
    motion.addEventListener('change', followMotion);
    term.loadAddon(fit);
    term.open(host);
    // Let only actions with a Work handler bubble past xterm. Shell input (including Ctrl+C) stays local.
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const id = shortcutAction(event, undefined, true);
      if (!id || terminalOwnsShortcut(event, id) || shortcutCovered()) return true;
      return ![
        'toggle-right',
        'toggle-left',
        'show-files',
        'show-search',
        'show-search-panel',
        'show-changes',
        'show-history',
        'open-settings',
        'focus-list',
        'show-ports',
        'create',
        'workspace-board',
        'fold-projects',
        'rename-workspace',
        'previous',
        'next',
        'move-tab-left',
        'move-tab-right',
        'quick-commands',
        'quick-open',
        'palette',
        'new-agent',
        'new-tab',
        'new-markdown',
        'open-markdown',
        'reopen-tab',
        'close-editors',
        'rename-tab',
        'next-pane',
        'previous-pane',
        'expand-pane',
        'history-back',
        'history-forward',
        'workspace-index',
      ].includes(id);
    });
    try {
      fit.fit();
    } catch {
      // Initial layout might still be settling.
    }
    termRef.current = term;
    setOpenedTerminal(term);

    const controller = new AbortController();
    let disposed = false;
    let activePtyId: string | null = null;
    let dataDisposable: { dispose: () => void } | null = null;
    let delivery: ReturnType<typeof startTerminalHandoff> | undefined;
    const handoff = tab.handoff;
    const startup = tab.startupCommand;
    const manual = () => {
      if (handoff?.status === 'waiting' && tab.handoff === handoff)
        actions.updateTerminalPane(tab.id, { handoff: { ...handoff, status: 'manual' } });
    };
    // Consume the command before the asynchronous start. A new mount must
    // never launch a second copy, even if the first PTY is still starting.
    if (startup) actions.updateTerminalPane(tab.id, { startupCommand: null });
    let interrupted = false;
    if (startup || handoff?.status === 'waiting') {
      const interrupt = () => {
        if (interrupted) return;
        interrupted = true;
        delivery?.interrupt();
        manual();
      };
      interruptStartup.current = interrupt;
      term.onKey(interrupt);
    }

    const sendResize = () => {
      try {
        if (host.clientWidth === 0 || host.clientHeight === 0) return;
        fit.fit();
      } catch {
        return;
      }
      if (activePtyId && isMyGo()) {
        void AppService.terminalResize(activePtyId, term.cols, term.rows).catch(() => {});
      }
    };

    syncLayoutRef.current = sendResize;
    let resizeFrame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(sendResize);
    });
    observer.observe(host);

    if (!isMyGo()) {
      const repo = tab.workspacePath.split('/').filter(Boolean).pop() || 'workspace';
      const cmdLine = tab.command || (tab.agent ? `${tab.agent}` : 'zsh');
      term.writeln(`\x1b[36m[Context]\x1b[0m`);
      term.writeln(`  \x1b[32m✓\x1b[0m ${tab.workspacePath || '~'}`);
      term.writeln(`\x1b[36m[Session]\x1b[0m`);
      term.writeln(`  \x1b[2m$ ${cmdLine}\x1b[0m`);
      term.writeln('');
      term.writeln(`\x1b[1m${tab.title || repo}\x1b[0m \x1b[2m· 应用内嵌入式终端已就绪（桌面端通过 Go PTY 实时交互）\x1b[0m`);
      term.write('\r\n\x1b[32m>\x1b[0m ');
      let lineBuf = '';
      dataDisposable = term.onData((data) => {
        if (data === '\r') {
          term.write('\r\n');
          if (lineBuf.trim()) {
            term.writeln(`\x1b[2m[preview] 已接收输入: ${lineBuf}\x1b[0m`);
          }
          lineBuf = '';
          term.write('\x1b[32m>\x1b[0m ');
        } else if (data === '\u007f') {
          if (lineBuf.length > 0) {
            lineBuf = lineBuf.slice(0, -1);
            term.write('\b \b');
          }
        } else {
          lineBuf += data;
          term.write(data);
        }
      });
    } else if (!tab.ptyId && (tab.status === 'exited' || tab.status === 'error')) {
      term.writeln(tab.status === 'exited' ? '[终端进程已结束 — 可从右键菜单重启]' : tab.error);
    } else {
      const start = async () => {
        try {
          let ptyId = tab.ptyId;
          // A reattached stream includes old output and may already have taken
          // user input. Only the component which created this PTY may deliver.
          if (ptyId) manual();
          if (!ptyId) {
            // Only the native service can exchange the reviewed, one-use request
            // for a fresh PTY. Restarting a pane never replays a plugin command.
            const started = tab.pluginRequest
              ? await PluginService.runTerminal(tab.pluginRequest)
              : await AppService.terminalStart({
                  workspacePath: tab.workspacePath,
                  ...(tab.initialDirectory ? { initialDirectory: tab.initialDirectory } : {}),
                  agent: tab.agent ?? '',
                  sessionId: tab.sessionId ?? '',
                  ...(tab.agentSession ? { agentSession: tab.agentSession } : {}),
                  model: tab.model ?? '',
                  command: tab.launchCommand ?? '',
                  ...(tab.agentArgs ? { agentArgs: tab.agentArgs } : {}),
                  ...(tab.launchOptions ? { handoff: tab.launchOptions } : {}),
                  cols: term.cols || 120,
                  rows: term.rows || 34,
                  ...(tab.inheritCwdFrom ? { inheritCwdFrom: tab.inheritCwdFrom } : {}),
                });
            if (disposed) {
              void AppService.terminalClose(started.id).catch(() => {});
              return;
            }
            ptyId = started.id;
            actions.updateTerminalPane(tab.id, {
              ptyId: started.id,
              pluginRequest: null,
              command: startup || started.command,
              title: startup ? tab.title : started.title || tab.title,
              status: 'running',
              error: '',
            });
            if (!interrupted && handoff?.status === 'waiting' && tab.agent && tab.launchOptions) {
              delivery = startTerminalHandoff({
                agent: tab.agent,
                prompt: handoff.prompt,
                screen: () => {
                  if (disposed || activePtyId !== started.id || tab.handoff !== handoff) return null;
                  const buffer = term.buffer.active;
                  const rows = Array.from(
                    { length: Math.min(term.rows, 120) },
                    (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '',
                  );
                  return { rows, alternate: buffer.type === 'alternate', bracketedPaste: term.modes.bracketedPasteMode };
                },
                write: (data) => writeTerminal(started.id, data),
                complete: (result) => {
                  if (disposed || tab.handoff !== handoff) return;
                  if (result === 'manual') return manual();
                  actions.updateTerminalPane(tab.id, { handoff: null });
                  if (result === 'draft') actions.notifyToast('已填入 Claude 草稿，检查后按回车发送');
                },
              });
            } else if (!interrupted && startup && !tab.agent && !tab.launchCommand) {
              delivery = startShellCommand(
                () => {
                  if (disposed || activePtyId !== started.id || term.buffer.active.type !== 'normal') return false;
                  const buffer = term.buffer.active;
                  const prompt = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? '';
                  return !!prompt.trim() && (term.modes.bracketedPasteMode || /[$%#>❯➜]\s*$/u.test(prompt));
                },
                () => writeTerminal(started.id, startup + '\r'),
                () => actions.notifyToast('快捷命令未能自动运行，请检查终端状态'),
              );
            }
            if (delivery) term.onWriteParsed(() => delivery?.rendered());
          }
          activePtyId = ptyId;
          ptyIdRef.current = ptyId;

          void AppService.terminalResize(ptyId, term.cols || 120, term.rows || 34).catch(() => {});

          dataDisposable = term.onData((input) => {
            if (activePtyId) {
              if ((input && !input.startsWith('\x1b[') && !input.startsWith('\x1b]')) || input.startsWith('\x1b[200~'))
                delivery?.interrupt();
              void writeTerminal(activePtyId, input).catch((e: unknown) => {
                if (isRemote && !disposed) actions.notifyToast(e instanceof Error ? e.message : String(e));
              });
            }
          });

          await AppService.terminalAttach.with({ signal: controller.signal })(
            ptyId,
            new Channel<string>((chunk) => {
              if (!disposed && chunk) term.write(decodeBase64ToBytes(chunk));
            }),
          );
          if (!disposed && (!tab.ptyId || tab.ptyId === ptyId)) {
            delivery?.interrupt();
            activePtyId = null;
            dataDisposable?.dispose();

            ptyIdRef.current = null;
            term.writeln('\r\n\x1b[2m[终端进程已结束 — 可从右键菜单重启]\x1b[0m');
            actions.updateTerminalPane(tab.id, { status: 'exited', ptyId: null });
          }
        } catch (err) {
          if (disposed || controller.signal.aborted || (activePtyId && tab.ptyId && activePtyId !== tab.ptyId)) return;
          delivery?.interrupt();
          manual();
          const message = err instanceof Error ? err.message : String(err);

          term.writeln(`\r\n\x1b[31m[终端启动失败] ${message}\x1b[0m`);
          actions.updateTerminalPane(tab.id, { status: 'error', error: message, ptyId: null });
        }
      };
      void start();
    }

    return () => {
      disposed = true;
      delivery?.cancel();
      interruptStartup.current = null;
      manual();
      controller.abort();
      observer.disconnect();
      cancelAnimationFrame(resizeFrame);
      dataDisposable?.dispose();
      motion.removeEventListener('change', followMotion);
      term.dispose();
      syncLayoutRef.current = null;
      termRef.current = null;
    };
    // Re-run only when tab identity or explicit restart changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id, tab.restartVersion, restartNonce]);

  // Sync terminal theme changes without restarting the PTY.
  useEffect(() => {
    const term = termRef.current;
    if (term) {
      term.options.theme = terminalTheme;
      term.options.fontFamily = fontFamily;
    }
  }, [terminalTheme, fontFamily]);

  useEffect(() => {
    if (!isActive) {
      interruptStartup.current?.();
      return;
    }
    if (!paneRef.current?.querySelector('[data-terminal-search] :focus')) termRef.current?.focus();
    syncLayoutRef.current?.();
  }, [isActive, restartNonce]);

  // Fit before the search addon's first animation frame. A later grid resize clears its selection.
  useLayoutEffect(() => {
    if (searching) syncLayoutRef.current?.();
  }, [searching, openedTerminal]);

  const showSearch = () => {
    setSearching(true);
    const input = paneRef.current?.querySelector<HTMLInputElement>('[data-terminal-search] input');
    input?.focus();
    input?.select();
  };
  const hideSearch = () => {
    setSearching(false);
    termRef.current?.clearSelection();
    termRef.current?.focus();
  };
  const split = (direction: 'row' | 'column') => actions.splitTerminalPane(groupId, tabId, direction);
  const handleRestart = () => {
    if (ptyIdRef.current && isMyGo()) {
      void AppService.terminalClose(ptyIdRef.current).catch(() => {});
    }
    ptyIdRef.current = null;
    actions.updateTerminalPane(tab.id, {
      ptyId: null,
      status: 'starting',
      startupCommand: null,
      pluginRequest: null,
      error: '',
      ...(tab.handoff ? { handoff: { ...tab.handoff, status: 'manual' } } : {}),
    });
    setRestartNonce((n) => n + 1);
  };

  const paste = async (fromMenu: boolean) => {
    const term = termRef.current;
    if (!term || status !== 'running') return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text || termRef.current !== term) return;
      if (fromMenu) term.focus();
      else if (document.activeElement !== term.textarea) return;
      term.paste(text);
    } catch {
      actions.notifyToast('无法读取剪贴板，请使用系统粘贴快捷键');
    }
  };
  const handleCopyCommand = () => {
    if (!tab.command) return;
    copyTextToClipboard(tab.command);
  };

  return renderPane(
    <>
      {openedTerminal && tab.ptyId && shell.workspace.path === tab.workspacePath && (
        <TerminalFileLinks
          key={tab.ptyId + '-' + tab.restartVersion}
          terminal={openedTerminal}
          ptyId={tab.ptyId}
          groupId={groupId}
          active={isActive}
        />
      )}
      <ContextMenu.Root
        modal={false}
        onOpenChange={(open) => {
          if (open) setSelection(termRef.current?.getSelection() ?? '');
        }}
      >
        <ContextMenu.Trigger asChild>
          <div
            ref={paneRef}
            className="bg-background relative flex h-full min-h-0 flex-1 flex-col"
            data-terminal-tab={tabId}
            data-terminal-pane={tab.id}
            onDragOverCapture={(event) => {
              if (!hasFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = status === 'running' ? 'copy' : 'none';
            }}
            onDropCapture={(event) => {
              if (!hasFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              const drag = readFileDrag(event.dataTransfer, JSON.stringify(fileScopeOf(shell.workspace)));
              const terminal = termRef.current;
              if (!drag || !terminal || status !== 'running' || shell.workspaceBusy) {
                actions.notifyToast('终端或工作区已变更，请重新拖入');
                return;
              }
              const text = terminalDropText(
                drag.rows.map((row) => absoluteFilePath(drag.root, row.path)),
                windowsHost,
                tab.command,
              );
              if (!text) {
                actions.notifyToast('路径包含终端无法直接粘贴的特殊字符');
                return;
              }
              actions.setActiveGroup(groupId);
              terminal.paste(text);
              terminal.focus();
            }}
            data-terminal-active={isActive ? '' : undefined}
            data-terminal-theme={terminalThemeMode}
            style={{ '--terminal-surface': terminalTheme.background, backgroundColor: terminalTheme.background } as CSSProperties}
            data-terminal-status={status}
          >
            {tab.handoff?.status === 'manual' && (
              <div
                role="status"
                className="bg-muted text-muted-foreground flex shrink-0 flex-wrap items-center gap-1 px-2 py-1 text-xs"
              >
                <span className="min-w-0 flex-1">无法确认交接内容是否已送达，请先检查终端输入框。</span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    if (tab.handoff) copyTextToClipboard(terminalPromptText(tab.handoff.prompt));
                  }}
                >
                  复制提示词
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="关闭交接提示"
                  onClick={() => actions.updateTerminalPane(tab.id, { handoff: null })}
                >
                  <X className="size-3" />
                </Button>
              </div>
            )}
            {searching && openedTerminal && (
              <TerminalSearch terminal={openedTerminal} dark={resolvedMode !== 'light'} close={hideSearch} />
            )}
            <div className="min-h-0 flex-1 overflow-hidden p-1" data-terminal-viewport="">
              <div
                ref={containerRef}
                className="h-full min-h-0 w-full overflow-hidden"
                onKeyDownCapture={(event) => {
                  const term = termRef.current;
                  const key = event.nativeEvent;
                  if (!term || event.target !== term.textarea) return;
                  if (searching && key.key === 'Escape' && !key.isComposing && key.keyCode !== 229) {
                    event.preventDefault();
                    event.stopPropagation();
                    hideSearch();
                    return;
                  }
                  const id = scopedShortcut('terminal', key, true);
                  if (id === 'find' && !terminalOwnsShortcut(key, id) && !shortcutCovered()) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!event.repeat) showSearch();
                    return;
                  }
                  const chord = id === 'terminal-paste' || overrides['terminal-paste'] ? shortcutKey(key) : null;
                  const nativePaste = chord && defaultChords('terminal-paste').includes(chord);
                  if (nativePaste && !id) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                  }
                  if (!id || !id.startsWith('terminal-') || shortcutCovered()) return;
                  // Without a selection Ctrl+C must still reach the shell as an interrupt.
                  if (id === 'terminal-copy' && !term.hasSelection()) return;
                  event.stopPropagation();
                  // Preserve the native clipboard gesture (including WebViews with no Clipboard API).
                  if (id === 'terminal-paste' && nativePaste && !event.repeat && status === 'running') return;
                  event.preventDefault();
                  if (event.repeat) return;
                  if (id === 'terminal-copy') copyTextToClipboard(term.getSelection());
                  else if (id === 'terminal-select-all') term.selectAll();
                  else if (id === 'terminal-paste') void paste(false);
                  else if (id === 'terminal-clear') term.clear();
                  else if (id === 'terminal-session') {
                    if (tab.sessionId) copyTextToClipboard(tab.sessionId);
                    else actions.notifyToast('当前终端没有智能体会话 ID');
                  }
                }}
                onMouseDown={() => termRef.current?.focus()}
              />
            </div>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="tab-context-menu tab-context-positioned" aria-label="终端操作">
            <ContextMenu.Item className="tab-context-item" disabled={!selection} onSelect={() => copyTextToClipboard(selection)}>
              <Copy />
              复制 <span className="tab-context-shortcut">{labels['terminal-copy']}</span>
            </ContextMenu.Item>
            <ContextMenu.Item className="tab-context-item" onSelect={() => termRef.current?.selectAll()}>
              <TextSelect />
              全选 <span className="tab-context-shortcut">{labels['terminal-select-all']}</span>
            </ContextMenu.Item>
            <ContextMenu.Item className="tab-context-item" disabled={status !== 'running'} onSelect={() => void paste(true)}>
              <ClipboardPaste />
              粘贴 <span className="tab-context-shortcut">{labels['terminal-paste']}</span>
            </ContextMenu.Item>
            <ContextMenu.Sub>
              <ContextMenu.SubTrigger className="tab-context-item">
                <Play />
                快捷命令
                <ChevronRight className="ml-auto" />
              </ContextMenu.SubTrigger>
              <ContextMenu.Portal>
                <ContextMenu.SubContent className="tab-context-menu tab-context-positioned w-60">
                  {commands
                    .filter((item) => item.action !== 'draft')
                    .map((item) => (
                      <ContextMenu.Item
                        key={item.id}
                        className="tab-context-item"
                        disabled={item.action === 'terminal-command' && status !== 'running'}
                        onSelect={() => {
                          if (item.action === 'agent-prompt') return run(item, groupId);
                          if (item.action !== 'terminal-command' || !termRef.current || status !== 'running') return;
                          termRef.current.input(terminalCommandLine(item.command) + (item.appendEnter ? '\r' : ''));
                          termRef.current.focus();
                        }}
                      >
                        {item.action === 'agent-prompt' ? <AgentIcon agent={item.agent} size={14} /> : <Play />}
                        <span className="min-w-0 flex-1 truncate">{item.title}</span>
                        {item.action === 'terminal-command' && !item.appendEnter && (
                          <span className="tab-context-shortcut">插入</span>
                        )}
                      </ContextMenu.Item>
                    ))}
                  <ContextMenu.Item className="tab-context-item" onSelect={() => setAddCommand(true)}>
                    <Plus />
                    添加快捷命令…
                  </ContextMenu.Item>
                </ContextMenu.SubContent>
              </ContextMenu.Portal>
            </ContextMenu.Sub>
            <ContextMenu.Separator className="tab-context-separator" />
            <ContextMenu.Item className="tab-context-item" disabled={!tab.command} onSelect={handleCopyCommand}>
              <Copy className="size-3" /> 复制终端命令
            </ContextMenu.Item>
            <ContextMenu.Item className="tab-context-item" disabled={!allowed.row} onSelect={() => split('row')}>
              <SquareSplitHorizontal className="size-3" /> 向右拆分终端{' '}
              {!terminalFirst && <span className="tab-context-shortcut">{labels['split-right']}</span>}
            </ContextMenu.Item>
            <ContextMenu.Item className="tab-context-item" disabled={!allowed.column} onSelect={() => split('column')}>
              <SquareSplitVertical className="size-3" /> 向下拆分终端{' '}
              {!terminalFirst && <span className="tab-context-shortcut">{labels['split-down']}</span>}
            </ContextMenu.Item>
            <ContextMenu.Sub>
              <ContextMenu.SubTrigger className="tab-context-item">
                <Copy />
                复制 ID
                <ChevronRight className="ml-auto" />
              </ContextMenu.SubTrigger>
              <ContextMenu.Portal>
                <ContextMenu.SubContent className="tab-context-menu tab-context-positioned">
                  {tab.sessionId && (
                    <ContextMenu.Item className="tab-context-item" onSelect={() => copyTextToClipboard(tab.sessionId!)}>
                      复制会话 ID <span className="tab-context-shortcut">{labels['terminal-session']}</span>
                    </ContextMenu.Item>
                  )}
                  <ContextMenu.Item className="tab-context-item" onSelect={() => copyTextToClipboard(tabId)}>
                    复制终端 ID
                  </ContextMenu.Item>
                  <ContextMenu.Item className="tab-context-item" onSelect={() => copyTextToClipboard(tab.id)}>
                    复制窗格 ID
                  </ContextMenu.Item>
                </ContextMenu.SubContent>
              </ContextMenu.Portal>
            </ContextMenu.Sub>
            <ContextMenu.Item className="tab-context-item" onSelect={() => termRef.current?.clear()}>
              <Eraser />
              清屏 <span className="tab-context-shortcut">{labels['terminal-clear']}</span>
            </ContextMenu.Item>
            <ContextMenu.Item className="tab-context-item" disabled={status === 'starting'} onSelect={handleRestart}>
              <RotateCcw className="size-3" /> 重启终端
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {addCommand && <QuickCommandDialog current={{ action: 'add' }} project={project} close={() => setAddCommand(false)} />}
    </>,
    <>
      <DropdownMenuItem onSelect={() => requestAnimationFrame(showSearch)}>
        <Search /> 在终端中查找{!terminalFirst && <DropdownMenuShortcut>{labels.find}</DropdownMenuShortcut>}
      </DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Palette /> 终端主题
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuLabel>终端主题</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={plugin.terminal ? 'plugin' : terminalThemeMode}
            onValueChange={handleTerminalThemeChange}
          >
            {plugin.terminal && <DropdownMenuRadioItem value="plugin">{plugin.terminal.name}</DropdownMenuRadioItem>}
            <DropdownMenuRadioItem value="app">跟随应用（{shell.theme === 'dark' ? '暗色' : '浅色'}）</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">暗色</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="black">纯黑</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="light">浅色</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => handleTerminalThemeChange('app')}>恢复跟随应用</DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {record && canHandOff && (
        <DropdownMenuItem onSelect={() => actions.requestSessionHandoff(record, groupId)}>
          <MessageSquarePlus /> 交接给其他智能体
        </DropdownMenuItem>
      )}
      {record && (
        <DropdownMenuItem onSelect={() => void actions.openSessionRecord(record, groupId)}>
          <MessagesSquare /> 在聊天中打开历史
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
    </>,
  );
}
