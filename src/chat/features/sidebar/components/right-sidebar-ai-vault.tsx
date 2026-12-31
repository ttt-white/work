import { hostName, isRemote, windowsDesktop } from '@/chat/shared/lib/remote-window';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useSessionArchive } from '@/chat/features/chat/lib/use-session-archive';
import { Input } from '@/chat/ui/input';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as AlertDialog from '@/chat/ui/alert-dialog-base';
import * as Dialog from '@/chat/ui/dialog-base';
import { isMyGo } from 'mygo-runtime';
import {
  ChevronDown,
  Copy,
  Archive,
  ArchiveRestore,
  EllipsisVertical,
  FileJson,
  FolderOpen,
  LocateFixed,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { AgentSessionHistoryIcon } from '@/chat/features/agents/components/agent-session-history-icon';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from '@/chat/shared/components/context-menu';
import { AGENT_NAMES, perAgent } from '@/chat/data';
import { useShell } from '@/chat/store';
import type { AgentId } from '@/chat/types';
import { AppService, type SessionRecord } from '@/mygo';
import { ShortcutKeyCombo } from '@/chat/ui/shortcut-key-combo';
import { Button } from '@/chat/ui/button';
import { resolveProjectMarks, softMarkColors } from '@/chat/shared/lib/repo-mark';
import {
  cleanVaultDisplayText,
  DEFAULT_VAULT_VIEW,
  filterVaultRows,
  normalizeVaultView,
  nextVaultDepth,
  VAULT_AGENTS,
  VAULT_SCOPES,
  VAULT_VIEW_KEY,
  vaultAdjustmentCount,
  vaultCodexResume,
  vaultMessages,
  vaultDetailTurns,
  vaultPreviewText,
  type VaultAgent,
  type VaultGroup,
  type VaultScope,
  type VaultView,
} from '@/chat/features/sidebar/lib/vault-view';
import { retryableLazy } from '../../../shared/components/retryable-lazy';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { openKeyboardContextMenu } from '@/chat/shared/lib/keyboard-context-menu';
import { VaultViewMenu } from '@/chat/features/sidebar/components/vault-view-menu';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/chat/ui/dropdown-menu';
import { cn } from '@/lib/class-names';

const VaultSessionList = retryableLazy('会话列表', async () => ({
  default: (await import('./vault-session-list')).VaultSessionList,
}));

type VaultSort = 'newest' | 'oldest' | 'messages' | 'title';
const SORT_LABELS: Record<VaultSort, string> = {
  newest: '最后更新',
  oldest: '最早更新',
  messages: '消息最多',
  title: '按标题',
};

function readVaultView(): VaultView {
  try {
    return normalizeVaultView(JSON.parse(window.localStorage.getItem(VAULT_VIEW_KEY) ?? 'null'));
  } catch {
    return DEFAULT_VAULT_VIEW;
  }
}

function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return '刚刚';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  return `${months} 个月前`;
}

function rolePrefix(role: string): string {
  if (role === 'user') return '你 · ';
  if (role === 'assistant') return '智能体 · ';
  return '';
}

function firstPrompt(record: SessionRecord) {
  return record.firstPrompt || vaultMessages(record).find((message) => message.role === 'user')?.text || '';
}

function normalizeAgent(agent: string): AgentId {
  return VAULT_AGENTS.find((id) => id === agent) ?? 'pi';
}

function buildVaultResumeCommand(record: SessionRecord, fallbackWorkspacePath: string): string {
  const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
  const cwd = record.projectPath || fallbackWorkspacePath;
  const quotedDir = cwd ? `cd ${quote(cwd)} && ` : '';
  const agent = normalizeAgent(record.agent);
  const rawId = record.id.replace(/^(?:pi|claude|codex):/, '');
  if (agent === 'pi') {
    if (record.filePath) return `${quotedDir}pi --session ${quote(record.filePath)}`;
    return `${quotedDir}pi${record.model ? ` --model ${quote(record.model)}` : ''}`;
  }
  if (agent === 'claude') {
    return `${quotedDir}claude${rawId ? ` --resume ${quote(rawId)}` : record.model ? ` --model ${quote(record.model)}` : ''}`;
  }
  if (agent === 'codex') {
    return `${quotedDir}codex${rawId ? ` resume ${quote(rawId)}` : record.model ? ` -m ${quote(record.model)}` : ''}`;
  }
  return `${quotedDir}${agent}`;
}

function isMacHost(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
}

type HistoryDialogProps = {
  agent: AgentId;
  query: string;
  onSelect: (record: SessionRecord, confirmed?: boolean) => Promise<void>;
  busy: boolean;
  onClose: () => void;
};

export function SessionHistoryDialog({ agent, query, busy, onSelect, onClose }: HistoryDialogProps) {
  const search = useRef<HTMLInputElement>(null);
  const [searchText, setSearchText] = useState(query);
  const [previous] = useState(() => document.activeElement);
  const [confirm, setConfirm] = useState<SessionRecord | null>(null);
  const { shell } = useShell();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/35" />
        <Dialog.Content
          className="bg-sidebar text-sidebar-foreground border-border shadow-floating fixed top-1/2 left-1/2 z-[81] flex h-[min(640px,calc(100vh-4rem))] w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border outline-none"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            search.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) {
              event.preventDefault();
              return;
            }
            if (searchText) {
              event.preventDefault();
              setSearchText('');
              search.current?.focus();
            }
          }}
        >
          <Dialog.Title className="sr-only">智能体会话历史</Dialog.Title>
          <RightAiVaultPanel
            dialog={{
              agent,
              query: searchText,
              setQuery: setSearchText,
              search,
              onSelect: (record) => {
                if (busy && !record.id.startsWith('live:') && record.projectPath === shell.workspace.path) setConfirm(record);
                else void onSelect(record);
              },
              onClose,
            }}
          />
          <div className="border-sidebar-border bg-sidebar text-muted-foreground flex shrink-0 items-center gap-3 border-t px-3 py-1.5 text-xs">
            <span className="inline-flex items-center gap-1">
              <ShortcutKeyCombo keys={['↑']} />
              <ShortcutKeyCombo keys={['↓']} />
              选择
            </span>
            <span className="inline-flex items-center gap-1">
              <ShortcutKeyCombo keys={[isMacHost() ? '⏎' : 'Enter']} />
              打开
            </span>
          </div>
          {confirm ? (
            <AlertDialog.Root
              open
              onOpenChange={(open) => {
                if (!open) setConfirm(null);
              }}
            >
              <AlertDialog.Portal>
                <AlertDialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
                <AlertDialog.Content className="work-dialog fixed top-1/2 left-1/2 z-[101] w-[min(420px,90vw)] -translate-x-1/2 -translate-y-1/2 p-4">
                  <AlertDialog.Title className="text-sm font-semibold">替换此聊天？</AlertDialog.Title>
                  <AlertDialog.Description className="text-muted-foreground mt-2 text-sm">
                    在此恢复“{vaultPreviewText(confirm.title) || confirm.title}”将停止 {AGENT_NAMES[agent]}{' '}
                    在此聊天中正在进行的工作
                  </AlertDialog.Description>
                  <div className="mt-4 flex justify-end gap-2">
                    <AlertDialog.Cancel asChild>
                      <Button variant="outline">取消</Button>
                    </AlertDialog.Cancel>
                    <AlertDialog.Action asChild>
                      <Button onClick={() => void onSelect(confirm, true)}>替换</Button>
                    </AlertDialog.Action>
                  </div>
                </AlertDialog.Content>
              </AlertDialog.Portal>
            </AlertDialog.Root>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type VaultDialog = {
  agent: AgentId;
  query: string;
  setQuery: (value: string) => void;
  search: React.RefObject<HTMLInputElement | null>;
  onSelect: (record: SessionRecord) => void;
  onClose: () => void;
};
export function RightAiVaultPanel({ dialog }: { dialog?: VaultDialog } = {}) {
  const { shell, actions } = useShell();
  const [scope, setScope] = useState<VaultScope>('workspace');
  const [archiveView, setArchiveView] = useState(false);
  const { archived, setArchived } = useSessionArchive();
  const archiveLabel = archiveView ? '取消归档' : '归档会话';
  const ArchiveIcon = archiveView ? ArchiveRestore : Archive;
  const [sidebarQuery, setSidebarQuery] = useState('');
  const sidebarSearch = useRef<HTMLInputElement>(null);
  const search = dialog?.search ?? sidebarSearch;
  const query = dialog?.query ?? sidebarQuery;
  const setQuery = dialog?.setQuery ?? setSidebarQuery;
  const [highlight, setHighlight] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<VaultSort>('newest');
  const [view, setView] = useState<VaultView>(() => {
    const base = readVaultView();
    if (!dialog) return base;
    const filter = VAULT_AGENTS.filter((agent) => agent === dialog.agent);
    return { ...base, agents: filter.length ? filter : VAULT_AGENTS };
  });
  const extendedScope = !archiveView && scope !== 'workspace';
  const adjustmentCount = vaultAdjustmentCount(view) + Number(extendedScope);
  const [menu, setMenu] = useState<(ContextMenuState & { sessionId: string }) | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SessionRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [projectMap, setProjectMap] = useState<{ key: string; byPath: Record<string, string> } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [menuTrigger, setMenuTrigger] = useState<HTMLElement | null>(null);
  const closeMenu = useCallback(() => {
    setMenu(null);
    menuTrigger?.focus({ preventScroll: true });
  }, [menuTrigger]);

  const activePath = shell.workspace.path;
  const canResumeCodex = (record: SessionRecord) =>
    isMyGo() && shell.available.includes('codex') && !!vaultCodexResume(record, activePath);
  const openHistory = (record: SessionRecord) =>
    dialog
      ? dialog.onSelect(record)
      : actions.openSessionRecord(record, undefined, canResumeCodex(record) ? 'resume' : 'preview');
  const openAlongside = (record: SessionRecord) => {
    dialog?.onClose();
    void actions.openSessionRecord(record, undefined, 'new');
  };
  const openLabel = (record: SessionRecord) => {
    if (record.id.startsWith('live:')) return '跳转到原窗格';
    if (canResumeCodex(record)) return shell.workspace.branch ? '在工作树中恢复' : '在工作区中恢复';
    return '打开会话';
  };
  const failedSessions = new Set<string>();
  for (const workspace of shell.workspaceActivity.values()) {
    for (const agent of workspace.agents) {
      if (!agent.failed) continue;
      failedSessions.add(`live:${agent.tabId}`);
      if (agent.sourceId) failedSessions.add(agent.sourceId);
    }
  }
  useEffect(() => {
    if (dialog) return;
    try {
      window.localStorage.setItem(VAULT_VIEW_KEY, JSON.stringify({ ...view, agentVersion: 2 }));
    } catch {
      /* Preferences are optional. */
    }
  }, [view, dialog]);
  useEffect(() => {
    if (!shell.sessionHistoryDepth || shell.sessionHistoryDepth < view.depth) void actions.refreshSessionHistory(view.depth);
  }, [actions, shell.sessionHistoryDepth, view.depth]);
  const projectListKey = JSON.stringify(shell.workspace.recent.map((project) => project.path));
  const needsProjectMap =
    shell.workspaceView !== 'starting' &&
    shell.workspace.recent.length > 0 &&
    ((!archiveView && scope === 'project') || ((archiveView || extendedScope) && view.group === 'project'));
  const projectRootByPath = needsProjectMap && projectMap?.key === projectListKey ? projectMap.byPath : undefined;
  useEffect(() => {
    if (!isMyGo() || !needsProjectMap || projectRootByPath) return;
    const controller = new AbortController();
    void AppService.sessionProjectGroups
      .with({ signal: controller.signal })()
      .then(
        (byPath) => {
          if (!controller.signal.aborted) setProjectMap({ key: projectListKey, byPath });
        },
        () => {
          /* Unresolved paths continue to be separate groups. */
        },
      );
    return () => controller.abort();
  }, [needsProjectMap, projectListKey, projectRootByPath]);
  const scopedPath = scope === 'all' || archiveView ? '' : activePath;
  // Keep the viewport if only visibility changed.
  const filterKey = JSON.stringify([archiveView, scope, scopedPath, query, sortBy, view.agents, view.group, view.hideEmpty]);
  const lastFilter = useRef(filterKey);
  useLayoutEffect(() => {
    if (lastFilter.current !== filterKey && listRef.current) listRef.current.scrollTop = 0;
    lastFilter.current = filterKey;
  }, [filterKey]);
  const projectsByPath = useMemo(
    () => new Map(shell.workspace.recent.map((project) => [project.path, project])),
    [shell.workspace.recent],
  );
  const marks = useMemo(() => resolveProjectMarks(shell.workspace.recent), [shell.workspace.recent]);
  const activeProjectName = useMemo(() => {
    if (!activePath) return '';
    return (
      shell.workspace.recent.find((p) => p.path === activePath)?.name ||
      activePath.split(/[\\/]/).filter(Boolean).pop() ||
      activePath
    );
  }, [activePath, shell.workspace.recent]);

  const { all, indexed } = useMemo(() => {
    let indexed = 0;
    const all = shell.sessionHistory.filter((record) => record.id.startsWith('live:') || ++indexed <= view.depth);
    return { all, indexed };
  }, [shell.sessionHistory, view.depth]);
  const nextDepth = nextVaultDepth(view.depth, indexed);
  const scopedSessions = useMemo(() => {
    const rows = all.filter((record) => archived.has(record.id) === archiveView);
    if (scope === 'all' || archiveView) return rows;
    if (!activePath) return [];
    if (scope === 'workspace') return rows.filter((record) => record.projectPath === activePath);
    const root = projectRootByPath?.[activePath] ?? activePath;
    return rows.filter((record) => (projectRootByPath?.[record.projectPath] ?? record.projectPath) === root);
  }, [activePath, projectRootByPath, scope, all, archived, archiveView]);

  const trimmedQuery = query.trim().toLowerCase();
  const matchingSessions = useMemo(() => {
    if (!trimmedQuery) return scopedSessions;
    return scopedSessions.filter((s) => {
      const haystack = `${s.title} ${s.preview} ${s.model} ${s.projectName} ${s.agent}`.toLowerCase();
      return (
        haystack.includes(trimmedQuery) ||
        vaultPreviewText(s.title).toLowerCase().includes(trimmedQuery) ||
        vaultPreviewText(s.preview || '')
          .toLowerCase()
          .includes(trimmedQuery) ||
        firstPrompt(s).toLowerCase().includes(trimmedQuery) ||
        vaultPreviewText(firstPrompt(s)).toLowerCase().includes(trimmedQuery)
      );
    });
  }, [scopedSessions, trimmedQuery]);

  // Count eligible sessions even for unchecked agents, so the menu shows what selecting each would add.
  const sourceCounts = useMemo(() => {
    const counts = perAgent(() => 0);
    for (const record of matchingSessions) {
      const agent = VAULT_AGENTS.find((id) => id === record.agent);
      if (agent && (!view.hideEmpty || record.messageCount > 0)) counts[agent] += 1;
    }
    return counts;
  }, [matchingSessions, view.hideEmpty]);

  const filteredSessions = useMemo(() => {
    const sorted = filterVaultRows(matchingSessions, view);
    sorted.sort((a, b) => {
      switch (sortBy) {
        case 'oldest':
          return a.updatedAt - b.updatedAt;
        case 'messages':
          return b.messageCount - a.messageCount || b.updatedAt - a.updatedAt;
        case 'title':
          return a.title.localeCompare(b.title, 'zh-CN');
        case 'newest':
        default:
          return b.updatedAt - a.updatedAt;
      }
    });
    return sorted;
  }, [matchingSessions, sortBy, view]);

  const grouped = useMemo(() => {
    if (trimmedQuery) return [{ key: 'search', name: '', path: '', sessions: filteredSessions }];
    const map = new Map<string, { key: string; name: string; path: string; sessions: SessionRecord[] }>();
    for (const record of filteredSessions) {
      const path =
        view.group === 'project' ? (projectRootByPath?.[record.projectPath] ?? record.projectPath) : record.projectPath;
      const key = `${view.group}:${view.group === 'agent' ? record.agent : path}`;
      const name =
        view.group === 'agent'
          ? AGENT_NAMES[normalizeAgent(record.agent)]
          : (view.group === 'project' && path === activePath ? activeProjectName : projectsByPath.get(path)?.name) ||
            path.split(/[\\/]/).filter(Boolean).pop() ||
            '未标记工作目录';
      const existing = map.get(key);
      if (existing) existing.sessions.push(record);
      else map.set(key, { key, name, path: view.group === 'agent' ? '' : path, sessions: [record] });
    }
    return Array.from(map.values());
  }, [activePath, activeProjectName, filteredSessions, projectRootByPath, projectsByPath, trimmedQuery, view.group]);

  const visibleRows = dialog ? grouped.flatMap((group) => group.sessions) : [];
  const highlighted = visibleRows.find((record) => record.id === highlight) ?? visibleRows[0];

  const setAgentEnabled = (agent: VaultAgent, enabled: boolean) =>
    setView((current) => ({
      ...current,
      agents: VAULT_AGENTS.filter((id) => (id === agent ? enabled : current.agents.includes(id))),
    }));
  const setGroup = (group: VaultGroup) => setView((current) => ({ ...current, group }));

  const hasFilters = !!trimmedQuery || view.hideEmpty || view.agents.length !== VAULT_AGENTS.length;
  const count = trimmedQuery
    ? `${filteredSessions.length} 条结果`
    : filteredSessions.length !== scopedSessions.length
      ? `${filteredSessions.length} / ${scopedSessions.length} 个会话`
      : `${filteredSessions.length} 个会话`;
  const countLabel = extendedScope ? VAULT_SCOPES[scope] + ' · ' + count : count;

  const host = isRemote ? hostName : isMacHost() ? '本地 Mac' : windowsDesktop ? '本地 Windows' : hostName;
  const lastRefresh = shell.sessionHistoryUpdatedAt ? '上次刷新 ' + formatRelativeTime(shell.sessionHistoryUpdatedAt) : '';

  const showError = (error: unknown) => actions.notifyToast(error instanceof Error ? error.message : String(error));
  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      actions.notifyToast(`已复制${label}`);
    } catch {
      actions.notifyToast(`复制${label}失败`);
    }
  };
  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await actions.trashSessionRecord(deleteTarget);
      setDeleteTarget(null);
      actions.notifyToast('会话日志已移到废纸篓');
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleting(false);
    }
  };
  const continueInTerminal = (record: SessionRecord) =>
    actions.continueInTerminal({
      workspacePath: record.projectPath || activePath,
      agent: normalizeAgent(record.agent),
      sessionId: record.agent === 'pi' ? record.filePath : record.id,
      model: record.model,
    });
  const openRowMenu = (event: React.MouseEvent<HTMLElement>, record: SessionRecord) => {
    event.preventDefault();
    event.stopPropagation();
    const displayTitle = vaultPreviewText(record.title) || record.title;
    const cwd = projectsByPath.get(record.projectPath)?.path;
    const file = isMyGo() && !!record.filePath;
    const live = record.id.startsWith('live:');
    const canResume = file && !!cwd && shell.available.some((agent) => agent === record.agent);
    const items: ContextMenuItem[] = [
      {
        id: 'open',
        label: openLabel(record),
        icon: live ? <LocateFixed /> : <Play />,
        onSelect: () => void openHistory(record),
      },
    ];
    items.push({
      id: 'archive',
      label: archiveLabel,
      icon: <ArchiveIcon />,
      onSelect: () => setArchived(record.id, !archiveView),
    });
    if (!live)
      items.push({
        id: 'new-chat',
        label: '在新聊天中打开历史',
        icon: <MessageSquarePlus />,
        onSelect: () => openAlongside(record),
      });
    if (cwd && cwd !== activePath)
      items.push({
        id: 'jump',
        label: '切换到会话工作区',
        icon: <LocateFixed />,
        disabled: shell.workspaceBusy || shell.gitBusy,
        onSelect: () => void actions.openProject(cwd),
      });
    if (canResume)
      items.push(
        {
          id: 'resume-terminal',
          label: '在新终端中恢复',
          icon: <SquareTerminal />,
          onSelect: () => void continueInTerminal(record),
        },
        {
          id: 'copy-resume-command',
          label: '复制恢复命令',
          icon: <Copy />,
          onSelect: () => void copy(buildVaultResumeCommand(record, activePath), '恢复命令'),
        },
      );
    if (vaultMessages(record).some((message) => message.text.trim()))
      items.push(
        { id: 'before-handoff', kind: 'separator' },
        {
          id: 'handoff',
          label: '交接给智能体',
          icon: <MessageSquarePlus />,
          onSelect: () => actions.requestSessionHandoff(record, shell.activeGroupId, trigger ?? undefined),
        },
      );
    if (file || (cwd && isMyGo())) items.push({ id: 'before-files', kind: 'separator' });
    if (file)
      items.push(
        {
          id: 'open-log',
          label: '打开日志',
          icon: <FileJson />,
          onSelect: () => void actions.openSessionLog(record, shell.activeGroupId),
        },
        {
          id: 'reveal-log',
          label: '显示日志',
          icon: <FolderOpen />,
          onSelect: () => void AppService.revealSessionLog(record.agent, record.id, record.filePath).catch(showError),
        },
      );
    if (cwd && isMyGo())
      items.push({
        id: 'open-cwd',
        label: '打开工作目录',
        icon: <FolderOpen />,
        onSelect: () => void AppService.openProjectItem(cwd, cwd, false).catch(showError),
      });
    items.push({ id: 'before-copy', kind: 'separator' });
    if (!live)
      items.push({
        id: 'copy-id',
        label: '复制会话 ID',
        onSelect: () => void copy(record.id.replace(/^(?:pi|claude|codex):/, ''), '会话 ID'),
      });
    if (file) items.push({ id: 'copy-log-path', label: '复制日志路径', onSelect: () => void copy(record.filePath, '日志路径') });
    items.push({
      id: 'copy-title',
      label: '复制会话标题',
      onSelect: () => void copy(cleanVaultDisplayText(record.title) || record.title, '会话标题'),
    });
    const prompt = firstPrompt(record);
    if (prompt) items.push({ id: 'copy-prompt', label: '复制首次提示', onSelect: () => void copy(prompt, '首次提示') });
    const turns = vaultDetailTurns(record.title, vaultMessages(record), prompt);
    if (turns.length)
      items.push({
        id: 'copy-turns',
        label: '复制最近轮次',
        onSelect: () => void copy(turns.map(({ role, text }) => rolePrefix(role) + text).join('\n'), '最近轮次'),
      });
    if (file)
      items.push(
        { id: 'before-delete', kind: 'separator' },
        {
          id: 'delete',
          label: '删除',
          icon: <Trash2 />,
          destructive: true,
          disabled: shell.anyChatActive,
          onSelect: () => {
            setDeleteError('');
            setDeleteTarget(record);
          },
        },
      );
    const button = event.type === 'click' ? event.currentTarget : null;
    const rect = button?.getBoundingClientRect();
    const trigger = button ?? event.currentTarget.querySelector<HTMLElement>('.orca-vault-row-hit');
    setHighlight(record.id);
    setMenuTrigger(trigger);
    setMenu({
      x: rect?.right ?? event.clientX,
      y: rect ? rect.bottom + 4 : event.clientY,
      label: `${displayTitle} 会话操作`,
      sessionId: record.id,
      items,
    });
  };

  return (
    <div className="orca-vault-panel" data-ai-vault-panel="" aria-busy={shell.sessionHistoryBusy}>
      <div data-vault-controls="" className="flex shrink-0 flex-col gap-1 px-2 pt-1 pb-1">
        <div className="flex min-w-0 items-center gap-1">
          <div className="work-search flex-1 gap-1">
            <Search className="size-3.5 shrink-0" />
            <Input
              surface="plain"
              className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-xs"
              type="search"
              ref={search}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setHighlight(null);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (dialog && highlighted && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const step = event.key === 'ArrowDown' ? 1 : -1;
                    setHighlight(
                      visibleRows[(visibleRows.indexOf(highlighted) + step + visibleRows.length) % visibleRows.length]?.id ??
                        null,
                    );
                    return;
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    if (!event.repeat) void openHistory(highlighted);
                    return;
                  }
                }
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  setQuery('');
                }
              }}
              placeholder="搜索会话"
              aria-label="搜索会话"
              spellCheck={false}
            />
            {query ? (
              <Button
                variant="plain"
                type="button"
                className="hover:text-foreground flex size-4 shrink-0 items-center justify-center"
                tooltip
                aria-label="清除会话搜索"
                onClick={() => {
                  setQuery('');
                  setHighlight(null);
                  search.current?.focus();
                }}
              >
                <X className="size-3" />
              </Button>
            ) : null}
          </div>
          <VaultViewMenu
            view={view}
            sourceCounts={sourceCounts}
            scope={archiveView ? undefined : scope}
            onScopeChange={setScope}
            searching={Boolean(trimmedQuery)}
            adjustmentCount={adjustmentCount}
            onAgentChange={setAgentEnabled}
            onAllAgentsChange={(enabled) => setView((current) => ({ ...current, agents: enabled ? VAULT_AGENTS : [] }))}
            onGroupChange={setGroup}
            onHideEmptyChange={(hideEmpty) => setView((current) => ({ ...current, hideEmpty }))}
            onDepthChange={(depth) => {
              setView((current) => ({ ...current, depth }));
              void actions.refreshSessionHistory(depth);
            }}
            onReset={() => {
              if (!archiveView) setScope('workspace');
              setView(DEFAULT_VAULT_VIEW);
              void actions.refreshSessionHistory(DEFAULT_VAULT_VIEW.depth);
              setSortBy('newest');
            }}
          />
          <Button
            variant="plain"
            type="button"
            className="app-right-toolbar-btn"
            tooltip={['刷新会话历史', host, lastRefresh].filter(Boolean).join(' · ')}
            aria-label="刷新会话历史"
            disabled={shell.sessionHistoryBusy}
            onClick={() => {
              void actions.refreshSessionHistory(view.depth);
            }}
          >
            <RefreshCw className={cn(shell.sessionHistoryBusy && 'animate-spin')} />
          </Button>
          {dialog ? (
            <Button
              variant="plain"
              type="button"
              className="app-right-toolbar-btn"
              tooltip
              aria-label="关闭"
              onClick={dialog.onClose}
            >
              <X className="size-3" />
            </Button>
          ) : null}
        </div>
        <ToggleGroup
          type="single"
          variant="segmented"
          size="xs"
          spacing={1}
          aria-label="会话范围"
          className="grid w-full grid-cols-2 rounded-md bg-(--work-field) p-0.5"
          value={archiveView ? 'archived' : 'workspace'}
          onValueChange={(value) => {
            if (value) setArchiveView(value === 'archived');
          }}
        >
          <ToggleGroupItem value="workspace" className="work-segment">
            工作区
          </ToggleGroupItem>
          <ToggleGroupItem value="archived" className="work-segment">
            归档
          </ToggleGroupItem>
        </ToggleGroup>
        <div className="text-muted-foreground flex h-6 min-w-0 items-center justify-between gap-1">
          <span className="min-w-0 truncate px-1 text-[11px] tabular-nums select-none" ref={titleOnOverflow(countLabel)}>
            {countLabel}
          </span>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost-muted"
                size="xs"
                className="px-1 text-[11px]"
                aria-label={'排序方式：' + SORT_LABELS[sortBy]}
              >
                {SORT_LABELS[sortBy]} <ChevronDown className="size-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-[90] min-w-32">
              <DropdownMenuRadioGroup value={sortBy} onValueChange={(value) => setSortBy(value as VaultSort)}>
                {(Object.entries(SORT_LABELS) as [VaultSort, string][]).map(([value, label]) => (
                  <DropdownMenuRadioItem key={value} value={value}>
                    {label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {(shell.sessionHistoryError || shell.sessionHistoryBusy) && (
          <span role="status" className={cn('px-1 text-[11px]', shell.sessionHistoryError ? 'text-destructive' : 'sr-only')}>
            {shell.sessionHistoryError ? '刷新失败，请重试' : '正在索引历史记录…'}
          </span>
        )}
      </div>

      {/* Scrollable session groups & rows */}
      <div
        ref={listRef}
        className="app-right-content orca-vault-body"
        data-right-sidebar-panel-card-body=""
        onScroll={() => {
          if (menu) closeMenu();
        }}
      >
        {filteredSessions.length === 0 ? (
          <div className="app-right-empty">
            <AgentSessionHistoryIcon className="size-5 opacity-50" />
            <span>
              {hasFilters ? '没有匹配的会话历史记录' : archiveView ? '暂无已归档会话' : '当前范围内暂无已索引的会话历史'}
            </span>
            {hasFilters ? (
              <Button
                variant="plain"
                type="button"
                className="file-pane-retry"
                onClick={() => {
                  setQuery('');
                  if (!archiveView) setScope('workspace');
                  setView(DEFAULT_VAULT_VIEW);
                }}
              >
                重置筛选条件
              </Button>
            ) : null}
          </div>
        ) : (
          <VaultSessionList
            loadingFallback={<PanelLoading label="会话列表" />}
            groups={grouped}
            highlighted={highlighted?.id}
            listRef={listRef}
            render={(record) => {
              const agentId = normalizeAgent(record.agent);
              const displayTitle = vaultPreviewText(record.title) || record.title;
              const showWorkspace = !!record.projectPath && (archiveView || extendedScope || record.projectPath !== activePath);
              const firstPromptText = firstPrompt(record);
              const preview = vaultPreviewText(record.preview);
              const summary = preview
                ? rolePrefix(record.previewRole) + preview
                : vaultPreviewText(firstPromptText) || '暂无消息预览';
              const isCurrent = !!activePath && record.projectPath === activePath;
              const project = projectsByPath.get(record.projectPath);
              const mark = marks.get(record.projectPath);
              const colors = mark ? softMarkColors(mark.color, shell.theme) : undefined;
              return (
                <div
                  key={record.id}
                  className="orca-vault-row @container"
                  data-vault-highlighted={record.id === (dialog ? highlighted?.id : highlight)}
                  data-vault-session={record.id}
                  onKeyDown={openKeyboardContextMenu}
                  onContextMenu={(event) => openRowMenu(event, record)}
                >
                  <Button
                    variant="plain"
                    type="button"
                    className="orca-vault-row-hit"
                    aria-pressed={dialog ? undefined : highlight === record.id}
                    aria-description={dialog ? undefined : '双击或按回车打开，右键查看更多操作'}
                    aria-haspopup="menu"
                    data-menu-open={menu?.sessionId === record.id || undefined}
                    onClick={() => (dialog ? void openHistory(record) : setHighlight(record.id))}
                    onDoubleClick={dialog ? undefined : () => void openHistory(record)}
                    onKeyDown={(event) => {
                      if (dialog || event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      if (!event.repeat) void openHistory(record);
                    }}
                  >
                    <div className="orca-vault-row-title" ref={titleOnOverflow(displayTitle)}>
                      {displayTitle}
                    </div>
                    <div className="orca-vault-row-preview" ref={titleOnOverflow(summary)}>
                      {summary}
                    </div>
                    <div className="orca-vault-row-meta">
                      <AgentIcon agent={agentId} size={13} />
                      {failedSessions.has(record.id) && (
                        <span className="bg-destructive size-1.5 shrink-0 rounded-full" aria-label="会话失败" />
                      )}
                      <span className="shrink-0">{AGENT_NAMES[agentId]}</span>
                      {showWorkspace && (
                        <span className="inline-flex min-w-0 items-center gap-1" title={record.projectPath}>
                          {mark && colors && (
                            <span
                              className="shrink-0 rounded-sm px-0.5"
                              style={{ background: colors.background, color: colors.foreground }}
                            >
                              {mark.monogram}
                            </span>
                          )}
                          <span className="truncate">
                            {isCurrent
                              ? shell.workspace.branch || project?.name || record.projectName
                              : project?.branch || record.projectName}
                          </span>
                        </span>
                      )}
                      <span className="hidden shrink-0 tabular-nums @[264px]:inline">· {record.messageCount} 条消息</span>
                      {record.model && (
                        <span className="hidden min-w-0 truncate @[310px]:inline" ref={titleOnOverflow(record.model)}>
                          · {record.model}
                        </span>
                      )}
                      <span className="ml-auto shrink-0 tabular-nums">{formatRelativeTime(record.updatedAt)}</span>
                    </div>
                  </Button>
                  <div className="orca-vault-row-actions">
                    <Button
                      variant="plain"
                      type="button"
                      className="orca-vault-row-btn"
                      tooltip
                      aria-label={archiveLabel}
                      onClick={() => setArchived(record.id, !archiveView)}
                    >
                      <ArchiveIcon />
                    </Button>
                    <Button
                      variant="plain"
                      type="button"
                      className="orca-vault-row-btn"
                      tooltip
                      aria-label="更多操作"
                      aria-haspopup="menu"
                      aria-expanded={menu?.sessionId === record.id}
                      onClick={(event) => openRowMenu(event, record)}
                    >
                      <EllipsisVertical />
                    </Button>
                  </div>
                </div>
              );
            }}
          />
        )}
        {nextDepth && !trimmedQuery ? (
          <div className="border-sidebar-border border-t p-2">
            <Button
              className="w-full"
              variant="ghost"
              size="xs"
              disabled={shell.sessionHistoryBusy}
              onClick={() => setView((current) => ({ ...current, depth: nextDepth }))}
            >
              {shell.sessionHistoryBusy ? '正在加载更多会话…' : '显示更多会话'}
            </Button>
          </div>
        ) : null}
      </div>

      {menu ? <ContextMenu menu={menu} onClose={closeMenu} /> : null}
      <AlertDialog.Root
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-[100] bg-black/35" />
          <AlertDialog.Content
            className="work-dialog fixed top-1/2 left-1/2 z-[101] w-[calc(100vw-2rem)] max-w-sm -translate-1/2 p-4"
            onEscapeKeyDown={(event) => {
              if (deleting) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (menuTrigger?.isConnected ? menuTrigger : listRef.current?.querySelector('button'))?.focus({
                preventScroll: true,
              });
            }}
          >
            <AlertDialog.Title className="text-sm font-semibold">删除会话日志？</AlertDialog.Title>
            <AlertDialog.Description className="text-muted-foreground mt-2 text-sm break-words">
              将把「{deleteTarget && (vaultPreviewText(deleteTarget.title) || deleteTarget.title)}
              」的日志移到系统废纸篓。该会话将不再出现在历史中，也不能用命令行恢复。项目文件不受影响。
            </AlertDialog.Description>
            {deleteError ? (
              <p role="alert" className="text-destructive mt-2 text-sm">
                {deleteError}
              </p>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" size="sm" variant="outline" disabled={deleting}>
                  取消
                </Button>
              </AlertDialog.Cancel>
              <Button type="button" size="sm" variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>
                {deleting ? '删除中…' : '移到废纸篓'}
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
