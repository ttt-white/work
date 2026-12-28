import {PanelButton, PluginPanel} from '../plugins/panel';
import { PendingContext, usePendingSource } from '../lib/use-pending-activity';
import PluginCenter from '../plugins/center';
import { settingsPage } from '../lib/page-loader';
import { retryableDialog, retryableLazy } from './retryable-lazy';
import {usePlugins} from '../plugins/client';
import { AppearanceContext, usePluginResources } from '../plugins/appearance';
import {localPlugins} from '../plugins/client';
import { railTarget, resolvePluginPage, type PluginPageTarget } from '../plugins/model';
import {PluginRuntime, PluginStatus} from '../plugins/runtime';
import { AgentCLIUpdates } from './agent-cli-updates';
import { GitHubProvider } from './github-pulls';
import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { RemoteStatus } from './remote-status';
import { isRemote, windowsDesktop } from '../lib/remote-window';
import { ProjectAdmissionProvider } from './add-project-menu';
import { Button } from '@/chat/ui/button';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { Activity, Suspense } from 'react';
import { automationPageHeader, ClosePageButton, PageHeader, pageSurface } from './page-layout';
import { useWorkerReports } from '@/chat/lib/use-worker-feed';
import { useAutomationTerminals } from '@/chat/lib/use-automation-terminals';
import { ReviewNotesContext, useReviewNotesState } from '@/chat/lib/use-review-notes';
import { ClearReviewNotes } from './review-notes-menu';
import { MarkdownCommands } from './markdown-commands';
import { WorkspaceSidebar } from './workspace-sidebar';
import { AwakeStatusButton } from './awake-status';

import { ExplorerDock, ExplorerSlot } from './explorer-dock';
import { ExplorerConfirmation } from './explorer-confirmation';
import { OrchestrationStatus } from './orchestration/status';
import { ResourceManager } from './resource-manager';
import { PortsStatusButton } from './ports-status';
import { WorkspacePortsContext, useWorkspacePortMonitor } from '@/chat/lib/use-terminal-ports';
import { projectNameFor } from '@/chat/lib/sidebar-projects';
import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowLeft, ArrowRight, FolderGit2, Moon, RefreshCw, Sun } from 'lucide-react';
import { AgentIcon } from '@/chat/components/AgentIcon';
import { AppRail, useRailWidth } from './app-rail';
import { useActivityBar } from './right-activity-bar';
import { LEFT_MIN, RIGHT_MIN } from '../lib/sidebar-layout';
import type { ChangeScope } from '@/chat/lib/source-control';
import { WorkbenchSurface } from '@/chat/components/workbench';
import { WorkspaceLanding } from '@/chat/components/workspace-landing';
import { WorktreeCatalogContext, useWorktreeCatalog, type WorktreeCatalog } from '@/chat/lib/use-worktree-catalog';
import { AGENT_NAMES } from '@/chat/data';
import { useShellFields, useShell, type ChatTabState, type RightSidebarTab, type WorkbenchGroup, type WorkbenchNode } from '@/chat/store';
import { cn } from '@/lib/class-names';
import * as StatusMenu from 'radix-ui/context-menu';
import { Check } from 'lucide-react';
import { statusItemLabels, statusItems, useStatusItems } from '@/chat/lib/use-status-items';
import { openKeyboardContextMenu } from '@/chat/lib/keyboard-context-menu';
import { LineBlameStatus } from './line-blame-status';

const RightAiVaultPanel = retryableLazy('历史会话', async () => ({
  default: (await import('./right-sidebar-ai-vault')).RightAiVaultPanel,
}));
const WorktreeDialog = retryableDialog(
  '新建工作区',
  async () => ({ default: (await import('./workspace-board-dialog')).WorktreeDialog }),
  ({ onClose }) => onClose(),
);
const ConversationFileDialog = retryableDialog('会话文件', async () => ({
  default: (await import('./linked-folder-list')).ConversationFileDialog,
}));
const RightSearchPanel = retryableLazy('搜索', async () => ({
  default: (await import('./right-sidebar-search')).RightSearchPanel,
}));

// A slow import can finish after the user has resumed typing in another pane.
function SearchLoading({ cancelFocus }: { cancelFocus: () => void }) {
  useLayoutEffect(() => {
    const controller = new AbortController();
    for (const event of ['pointerdown', 'keydown', 'input', 'focusin']) {
      document.addEventListener(event, cancelFocus, { capture: true, signal: controller.signal });
    }
    return () => controller.abort();
  }, [cancelFocus]);
  return <PanelLoading label="搜索" />;
}

function SearchPanel() {
  const [autoFocus, setAutoFocus] = useState(true);
  const cancelFocus = useCallback(() => setAutoFocus(false), []);
  return <RightSearchPanel autoFocus={autoFocus} loadingFallback={<SearchLoading cancelFocus={cancelFocus} />} />;
}

const RightSourceControlPanel = retryableLazy('源代码管理', async () => ({
  default: (await import('./right-sidebar-source-control')).RightSourceControlPanel,
}));
const SettingsPage = retryableLazy('设置', async () => ({ default: (await settingsPage.load()).SettingsPage }), {
  preloaded: () => settingsPage.cached?.SettingsPage,
});
const WorkspaceBoardPanel = retryableDialog(
  '工作区看板',
  async () => ({ default: (await import('./workspace-board')).WorkspaceBoardPanel }),
  ({ catalog }) => catalog.close(),
);
const SessionHandoffDialog = retryableDialog('会话交接', async () => ({
  default: (await import('./session-handoff-dialog')).SessionHandoffDialog,
}));


function SidebarToggleGlyph({ side = 'left' }: { side?: 'left' | 'right' }) {
  if (side === 'right') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="3.5" width="13" height="9" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
        <path d="M12.3 3.5H10V12.5H12.3A2.2 2.2 0 0 0 14.5 10.3V5.7A2.2 2.2 0 0 0 12.3 3.5Z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="3.5" width="13" height="9" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3.7 3.5H6V12.5H3.7A2.2 2.2 0 0 1 1.5 10.3V5.7A2.2 2.2 0 0 1 3.7 3.5Z" fill="currentColor" />
    </svg>
  );
}

function useResizeDrag(
  onStart: (clientX: number) => void,
  onMove: (clientX: number, clientY: number) => void,
) {
  const moveRef = useRef(onMove);
  useLayoutEffect(() => {
    moveRef.current = onMove;
  }, [onMove]);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    const move = (event: PointerEvent) => moveRef.current(event.clientX, event.clientY);
    const finish = () => {
      setDragging(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [dragging]);

  const begin = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      onStart(event.clientX);
      setDragging(true);
    },
    [onStart],
  );
  return { dragging, begin };
}

function SidebarResizeHandle({
  side,
  width,
  maxWidth,
  setWidth,
}: {
  side: 'left' | 'right';
  width: number;
  maxWidth: number;
  setWidth: (width: number) => void;
}) {
  const left = side === 'left';
  const direction = left ? 1 : -1;
  const minWidth = left ? LEFT_MIN : RIGHT_MIN;
  const drag = useRef({ startX: 0, startWidth: 0 });
  const { dragging, begin } = useResizeDrag(
    (clientX) => {
      drag.current = { startX: clientX, startWidth: width };
    },
    (clientX) => setWidth(drag.current.startWidth + direction * (clientX - drag.current.startX)),
  );
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={left ? '调整侧边栏宽度' : '调整右侧边栏宽度'}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      data-dragging={dragging}
      className={left ? 'app-sidebar-resize' : 'right-resize-handle'}
      onPointerDown={begin}
      onDoubleClick={() => setWidth(left ? 280 : 350)}
      onKeyDown={(event) => {
        switch (event.key) {
          case 'ArrowLeft': setWidth(width - direction * 10); break;
          case 'ArrowRight': setWidth(width + direction * 10); break;
          case 'Home': setWidth(minWidth); break;
          case 'End': setWidth(maxWidth); break;
          default: return;
        }
        event.preventDefault();
      }}
    />
  );
}

function TitlebarLeft() {
  const { shell, actions } = useShellFields('automationPage', 'pluginPage', 'settingsOpen', 'sidebarOpen', 'canGoBack', 'workspaceBusy', 'canGoForward');
  const page = !!shell.automationPage || !!shell.pluginPage || shell.settingsOpen;
  const listVisible = shell.sidebarOpen && !page;
  return (
    <div className="app-titlebar-left" data-titlebar-left="">
      <div className="app-titlebar-inner">
        <div className="app-titlebar-traffic-pad" aria-hidden="true" />
        {shell.sidebarOpen && <span className="app-titlebar-name">Work</span>}
        <Button
          variant="plain"
          type="button"
          className="sidebar-toggle"
          aria-label="切换侧边栏"
          shortcut="toggle-left" tooltipSide="bottom"
          aria-expanded={listVisible}
          onClick={page ? () => actions.returnToWorkspaces() : actions.toggleSidebar}
        >
          <SidebarToggleGlyph />
        </Button>
        <div className="app-titlebar-nav">
          <Button
            variant="plain"
            type="button"
            className="sidebar-toggle sidebar-toggle-compact"
            aria-label="后退"
            shortcut="history-back" tooltipSide="bottom"
            disabled={!shell.canGoBack || shell.workspaceBusy}
            data-history-available={shell.canGoBack || undefined}
            onClick={actions.goBack}
          >
            <ArrowLeft className="size-3" />
          </Button>
          <Button
            variant="plain"
            type="button"
            className="sidebar-toggle sidebar-toggle-compact"
            aria-label="前进"
            shortcut="history-forward" tooltipSide="bottom"
            disabled={!shell.canGoForward || shell.workspaceBusy}
            data-history-available={shell.canGoForward || undefined}
            onClick={actions.goForward}
          >
            <ArrowRight className="size-3" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function StatusRingGauge({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 4.6;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="app-status-ring-gauge">
      <circle cx="6" cy="6" r={r} fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.5" />
      <circle
        cx="6"
        cy="6"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform="rotate(-90 6 6)"
      />
    </svg>
  );
}

function AppLeftColumn({ catalog, pageOpen }: { catalog: WorktreeCatalog; pageOpen: boolean }) {
  const { shell, actions } = useShellFields('sidebarOpen', 'sidebarWidth', 'sidebarMaxWidth', 'workspaceBusy', 'settingsOpen', 'settingsTarget');
  // The titlebar keeps the saved column width even when the list is temporarily hidden.
  const leftWidth = useRailWidth() + (shell.sidebarOpen ? shell.sidebarWidth : 0);
  return (
    <div
      className={pageOpen ? 'relative flex min-h-0 shrink-0' : 'app-left-column'}
      data-app-left-column=""
      data-workspace-busy={shell.workspaceBusy || undefined}
      data-sidebar-open={shell.sidebarOpen}
      style={{ '--left-column-width': `${leftWidth}px` } as CSSProperties}
    >
      {(!shell.settingsOpen || shell.settingsTarget===railTarget) && <TitlebarLeft />}
      {/* The rail stays in the same slot at the same height, including during lazy page loads. */}
      <div className="app-rail-shell">
        <div className="app-rail-spacer" />
        <AppRail catalog={catalog} />
      </div>
      <Activity mode={pageOpen ? 'hidden' : 'visible'}>
        <WorkspaceSidebar catalog={catalog}>
          {shell.sidebarOpen ? <SidebarResizeHandle side="left" width={shell.sidebarWidth} maxWidth={shell.sidebarMaxWidth} setWidth={actions.setSidebarWidth} /> : null}
        </WorkspaceSidebar>
      </Activity>
    </div>
  );
}

function findGroupById(node: WorkbenchNode, groupId: string): WorkbenchGroup | null {
  if (node.kind === 'group') return node.group.id === groupId ? node.group : null;
  return findGroupById(node.first, groupId) ?? findGroupById(node.second, groupId);
}

function RightSidebar({ repository }: { repository: string }) {
  const { shell, actions } = useShellFields('rightSidebarTab', 'previousRightTab', 'rightSidebarWidth', 'rightSidebarMaxWidth', 'workspace');
  const tab: RightSidebarTab = shell.rightSidebarTab;
  const { panel } = usePlugins();
  const activity = useActivityBar(panel);
  const sideWidth = activity.side ? 40 : 0;
  const [scope, setScope] = useState<ChangeScope>('all');

  return (
    <aside
      className="app-right-sidebar-shell"
      data-right-sidebar-open=""
      aria-label="右侧边栏"
      style={{ '--right-sidebar-panel-width': `${shell.rightSidebarWidth + sideWidth}px` } as CSSProperties}
    >
      <SidebarResizeHandle side="right" width={shell.rightSidebarWidth} maxWidth={shell.rightSidebarMaxWidth} setWidth={actions.setRightSidebarWidth} />
      <div className="app-right-column" data-right-sidebar-panel-column="">
        <div className="app-right-header">
          {activity.side ? (
            <span className="text-foreground min-w-0 flex-1 truncate pl-3 text-xs font-medium">
              {activity.title}
            </span>
          ) : (
            activity.bar
          )}
          <div className="app-right-header-actions">
            <PanelButton panel={panel} extensions={activity.extensions} />
            <Button
              variant="plain"
              type="button"
              className="sidebar-toggle mr-1"
              aria-label="切换右侧边栏"
              shortcut="toggle-right" tooltipSide="bottom"
              aria-expanded={true}
              aria-controls="right-sidebar-content"
              onClick={actions.toggleRightSidebar}
            >
              <SidebarToggleGlyph side="right" />
            </Button>
          </div>
        </div>
        <div
          id="right-sidebar-content"
          role="tabpanel"
          aria-labelledby={activity.labelId}
          className="app-right-panel-card"
          data-right-sidebar-panel-card=""
        >
          {panel ? (
            <Suspense fallback={null}>
              <PluginPanel panel={panel} />
            </Suspense>
          ) : (
            <>
              {tab === 'files' && <ExplorerSlot side="right" />}
              {/* Suspend the displaced tool's listeners but retain its search, filters and draft. */}
              <Activity mode={tab === 'files' ? 'hidden' : 'visible'}>
                <Suspense fallback={null}>
                  {shell.previousRightTab === 'search' && <SearchPanel />}
                  {shell.previousRightTab === 'changes' && (
                    <RightSourceControlPanel
                      loadingFallback={<PanelLoading label="源代码管理" />}
                      repository={repository}
                      scope={scope}
                      setScope={setScope}
                      reveal={actions.revealInExplorer}
                      key={JSON.stringify([shell.workspace.path, shell.workspace.branch, repository])}
                    />
                  )}
                  {shell.previousRightTab === 'ai-vault' && <RightAiVaultPanel />}
                </Suspense>
              </Activity>
            </>
          )}
        </div>
      </div>
      {activity.side ? activity.bar : null}
    </aside>
  );
}

function findActiveChatTab(root: WorkbenchNode, activeGroupId: string): ChatTabState | null {
  const group = findGroupById(root, activeGroupId);
  if (group) {
    const active = group.tabs.find((tab) => tab.id === group.activeTabId);
    if (active?.kind === 'chat') return active;
  }
  const stack: WorkbenchNode[] = [root];
  while (stack.length > 0) {
    const node = stack.shift();
    if (!node) continue;
    if (node.kind === 'group') {
      for (const tab of node.group.tabs) {
        if (tab.kind === 'chat') return tab;
      }
    } else {
      stack.push(node.first, node.second);
    }
  }
  return null;
}

function StatusBar({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell, actions } = useShell();
  const [show, update] = useStatusItems();
  const tabId = findGroupById(shell.root, shell.activeGroupId)?.activeTabId ?? undefined;
  const { workspace } = shell;
  const activeChat = findActiveChatTab(shell.root, shell.activeGroupId);
  const activeAgent = activeChat?.session.pendingSwitch ?? activeChat?.session.activeAgent;
  const usage = activeChat?.session.usage ?? null;
  const usagePercent = usage?.window ? Math.min(100, Math.round((usage.tokens / usage.window) * 100)) : null;
  const projectName = workspace.path ? projectNameFor(workspace.path, workspace.recent) : '';
  const branchLabel = workspace.detached ? `分离头指针 · ${workspace.branch || 'HEAD'}` : workspace.branch || '本地文件夹';
  const modelCount = shell.available.reduce((total, id) => total + shell.catalog[id].length, 0);
  const selectedModel = activeChat && activeAgent ? activeChat.session.selections[activeAgent]?.model || '' : '';
  const warning = shell.catalogWarning || workspace.gitWarning;

  return (
    <StatusMenu.Root modal={false}>
      <StatusMenu.Trigger asChild>
        <footer
          data-orca-status-bar=""
          aria-label="状态栏"
          tabIndex={0}
          onKeyDown={openKeyboardContextMenu}
          className="app-status-bar focus-visible:ring-ring focus-visible:ring-1 focus-visible:ring-inset"
        >
          <div className="app-status-group">
            <RemoteStatus />
            <PluginStatus side="left" />
            {show.usage && (
              <span className="app-status-item app-status-usage" title={selectedModel || undefined}>
                {shell.catalogBusy || shell.workspaceBusy ? (
                  <>
                    <span className="app-status-dot" data-busy="true" />
                    <span>{isRemote ? '正在读取主机环境…' : '正在读取本机环境…'}</span>
                  </>
                ) : activeAgent && shell.available.includes(activeAgent) ? (
                  usagePercent !== null ? (
                    <>
                      <span>已用</span>
                      <StatusRingGauge percent={usagePercent} />
                      <span className="text-foreground tabular-nums">{usagePercent}%</span>
                    </>
                  ) : (
                    <>
                      <AgentIcon agent={activeAgent} size={12} />
                      <span>{AGENT_NAMES[activeAgent]} · 就绪</span>
                    </>
                  )
                ) : shell.catalogWarning ? (
                  <>
                    <span className="app-status-dot" />
                    <span>{isRemote ? '远程模型不可用' : '本机模型不可用'}</span>
                  </>
                ) : modelCount > 0 ? (
                  <>
                    <span className="app-status-dot" />
                    <span>已发现 {modelCount} 个模型</span>
                  </>
                ) : (
                  <>
                    <span className="app-status-dot" />
                    <span>未发现可用模型</span>
                  </>
                )}
              </span>
            )}
            <Button
              variant="plain"
              type="button"
              className="app-status-btn"
              aria-label="刷新工作区与会话历史"
              tooltip
              disabled={shell.workspaceBusy || shell.catalogBusy}
              onClick={() => {
                void actions.refreshWorkspace();
                void actions.refreshSessionHistory();
              }}
            >
              <RefreshCw className={cn((shell.workspaceBusy || shell.catalogBusy) && 'animate-spin')} />
            </Button>
            {warning ? (
              <span className="app-status-item app-status-warning app-status-secondary" ref={titleOnOverflow(warning)}>
                {warning}
              </span>
            ) : null}
          </div>
          <div className="app-status-group app-status-right">
            <PluginStatus side="right" />
            {show.workspace &&
              (workspace.path ? (
                <Button
                  variant="plain"
                  type="button"
                  className="app-status-btn min-w-0"
                  aria-label={projectName + ' · ' + branchLabel}
                  title={workspace.path}
                  onClick={actions.revealActiveWorkspace}
                >
                  <FolderGit2 />
                  <span className="truncate">
                    {projectName} · {branchLabel}
                  </span>
                </Button>
              ) : (
                <span className="app-status-item">未选择项目</span>
              ))}
            {show.blame && <LineBlameStatus tabId={tabId} />}
            <div className="flex shrink-0 items-center gap-2.5" data-workspace-system-tools="">
              {show.awake && <AwakeStatusButton />}
              {show.orchestration && <OrchestrationStatus />}
              {show.resources && <ResourceManager catalog={catalog} />}
              <PortsStatusButton visible={show.ports} />
            </div>
            {show.theme && (
              <Button
                variant="plain"
                type="button"
                className="app-status-btn"
                aria-label={shell.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
                tooltip
                onClick={actions.toggleTheme}
              >
                {shell.theme === 'dark' ? <Sun /> : <Moon />}
              </Button>
            )}
            {show.cliUpdates && <AgentCLIUpdates />}
          </div>
        </footer>
      </StatusMenu.Trigger>
      <StatusMenu.Portal>
        <StatusMenu.Content
          aria-label="自定义状态栏"
          className="work-menu z-[90] min-w-44 text-xs"
        >
          {statusItems.map((id) => (
            <StatusMenu.CheckboxItem
              key={id}
              checked={show[id]}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(next) => update((prev) => ({ ...prev, [id]: next === true }))}
              className="focus:bg-accent relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-6 pl-7 outline-none select-none"
            >
              <StatusMenu.ItemIndicator className="absolute left-2">
                <Check className="size-3.5" />
              </StatusMenu.ItemIndicator>
              {statusItemLabels[id]}
            </StatusMenu.CheckboxItem>
          ))}
        </StatusMenu.Content>
      </StatusMenu.Portal>
    </StatusMenu.Root>
  );
}

function Toast() {
  const { shell, actions } = useShellFields('toast');
  const { toast } = shell;
  if (!toast) return null;
  return (
    <div className="app-toast" role="status">
      <span>{toast.text}</span>
      {toast.canUndo ? (
        <Button variant="plain" type="button" data-toast-undo="" onClick={() => actions.undoToast(toast.id)}>
          撤销
        </Button>
      ) : null}
      <Button variant="plain" type="button" onClick={actions.dismissToast}>
        关闭
      </Button>
    </div>
  );
}

function WorkspaceContent({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell } = useShellFields('workspace');
  const create = () => catalog.requestCreation();
  const landing = <WorkspaceLanding onCreate={create} />;
  return (
    <div className="app-card-slot relative" data-shell-card-slot="">
      <WorkbenchSurface landing={landing} />
      <MarkdownCommands />
      {catalog.open ? <WorkspaceBoardPanel catalog={catalog} active={shell.workspace.path} /> : null}
      {catalog.creation ? (
        <WorktreeDialog
          catalog={catalog}
          action={{ kind: 'create', ...catalog.creation, enter: true }}
          active={catalog.creation.path}
          onClose={catalog.dismissCreation}
        />
      ) : null}
    </div>
  );
}

// Keep inventory refreshes local to the controls that display port data.
function PortProvider({ children }: { children: React.ReactNode }) {
  const monitor = useWorkspacePortMonitor();
  return <WorkspacePortsContext value={monitor}>{children}</WorkspacePortsContext>;
}

function PendingProvider({children}:{children:React.ReactNode}){
  const source=usePendingSource();
  return <PendingContext value={source}>{children}</PendingContext>;
}
export function AppShell() {
  return (
    <PortProvider>
      <GitHubProvider>
        <PendingProvider><AppFrame /></PendingProvider>
      </GitHubProvider>
    </PortProvider>
  );
}

const OrchestrationDialog = retryableDialog('任务编排', () => import('./orchestration/dialog'));
const AutomationsPage = retryableLazy('自动化', () => import('./automations/page'));
function PluginPage({ target }: { target: PluginPageTarget }) {
  const { snapshot } = usePlugins();
  const { actions } = useShellFields('pluginPage');
  const page = resolvePluginPage(snapshot, target);
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, [target]);
  if (!page) return null;
  const label = page.item.leftSidebarTitle;
  return (
    <>
      <div className="flex h-(--app-header-height) shrink-0 items-center justify-end pr-[calc(4px+var(--mygo-titlebar-inset-right,0px))] select-none [--app-region:drag]">
        <span className="text-muted-foreground absolute left-1/2 max-w-1/3 -translate-x-1/2 truncate text-[13px] font-medium max-[680px]:hidden" title={label}>
          {label}
        </span>
        <div className="[--app-region:no-drag]">
          <ClosePageButton label={'关闭 ' + label} close={actions.closePluginPage} />
        </div>
      </div>
      <main
        ref={root}
        id="plugin-page"
        data-rail-page=""
        data-plugin-page={page.manifest.key + '/' + page.item.id}
        aria-label={label}
        tabIndex={-1}
        className={cn(pageSurface, 'outline-none')}
      >
        <PluginPanel panel={page} page />
      </main>
    </>
  );
}
function RailPage({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell, actions } = useShellFields('settingsOpen', 'settingsSection', 'settingsTarget', 'automationPage', 'pluginPage');
  return (
    <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-clip" data-app-page-column="">
      {!shell.pluginPage && <div className="h-(--app-header-height) shrink-0 select-none [--app-region:drag]" />}
      {shell.pluginPage ? (
        <PluginPage target={shell.pluginPage} />
      ) : shell.settingsOpen && shell.settingsSection==='plugins' && shell.settingsTarget===railTarget && localPlugins() ? (
        <PluginCenter />
      ) : shell.automationPage ? (
        <AutomationsPage
          catalog={catalog}
          route={shell.automationPage}
          onLoadErrorClose={actions.closeAutomations}
          loadingFallback={
            <div className={cn(pageSurface, '@container')} aria-busy="true">
              <PageHeader divided={false} className={automationPageHeader}>
                <span className="text-[15px] font-semibold tracking-tight">自动化</span>
              </PageHeader>
              <span className="text-muted-foreground m-auto text-sm" role="status">
                正在加载自动化…
              </span>
            </div>
          }
        />
      ) : (
        <SettingsPage catalog={catalog} onLoadErrorClose={actions.closeSettings} />
      )}
    </div>
  );
}

function AppFrame() {
  useAutomationTerminals();
  const catalog = useWorktreeCatalog();
  useWorkerReports(catalog);
  const { shell, actions } = useShellFields('theme', 'settingsOpen', 'automationPage', 'pluginPage', 'workspace', 'workspaceDetailsBusy', 'conversationPreview', 'rightSidebarOpen', 'sidebarOpen', 'orchestration', 'handoffRequest');
  const appearance = usePluginResources(shell.theme, actions.setPluginTheme, actions.notifyToast);
  const { handoffRequest } = shell;
  const pageOpen = shell.settingsOpen || !!shell.automationPage || !!shell.pluginPage;
  const review = useReviewNotesState(catalog.byPath.get(shell.workspace.path)?.id);
  return (
    <div
      className={cn('app-layout', shell.theme === 'dark' && 'dark')}
      data-windows={windowsDesktop || undefined}
      data-theme={shell.theme}
      data-workspace-details-busy={shell.workspaceDetailsBusy || undefined}
    >
      <AppearanceContext value={appearance}><ProjectAdmissionProvider catalog={catalog}>
        <div className="app-shell-frame app-layout-frame" data-shell-card="">
          <WorktreeCatalogContext value={catalog}>
            <ReviewNotesContext value={review}>
              <ExplorerDock>
                <div className="app-shell-main">
                  <div className="app-shell-row">
                    <AppLeftColumn catalog={catalog} pageOpen={pageOpen} />
                    {pageOpen ? <RailPage catalog={catalog} /> : <WorkspaceContent catalog={catalog} />}
                  </div>
                </div>
                {!pageOpen && <ClearReviewNotes />}
                {!pageOpen && shell.conversationPreview && (
                  <ConversationFileDialog preview={shell.conversationPreview} onLoadErrorClose={actions.closeConversationPreview} />
                )}
                {!pageOpen && shell.rightSidebarOpen && (
                  <RightSidebar
                    key={shell.workspace.path}
                    repository={catalog.byPath.get(shell.workspace.path)?.repository.path ?? shell.workspace.path}
                  />
                )}
              </ExplorerDock>
            </ReviewNotesContext>
          </WorktreeCatalogContext>
        </div>
        {shell.sidebarOpen && !pageOpen ? (
          <Button
            variant="plain"
            type="button"
            className="mobile-sidebar-scrim"
            aria-label="关闭侧边栏遮罩"
            tabIndex={-1}
            onClick={() => actions.setSidebarOpen(false)}
          />
        ) : null}
        <StatusBar catalog={catalog} />
        {localPlugins() && <PluginRuntime catalog={catalog}/>} 
        {shell.orchestration && (
          <OrchestrationDialog seed={shell.orchestration} catalog={catalog} onLoadErrorClose={() => actions.closeOrchestration()} />
        )}
        {handoffRequest && (
          <SessionHandoffDialog
            key={handoffRequest.nonce}
            request={handoffRequest}
            onLoadErrorClose={() => actions.consumeSessionHandoff(handoffRequest.nonce)}
          />
        )}
        <ExplorerConfirmation />
      </ProjectAdmissionProvider></AppearanceContext>
      <Toast />
    </div>
  );
}
