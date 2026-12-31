import { ChangePanelContext, type ChangePanelTarget } from '../features/chat/lib/use-chat-changes';
import { PanelButton, PluginPanel } from '../plugins/panel';
import { PendingContext, usePendingSource } from '../features/sidebar/lib/use-pending-activity';
import { pluginCenterPage, settingsPage } from './page-loader';
import { retryableAction, retryableDialog, retryableLazy } from '../shared/components/retryable-lazy';
import { usePlugins } from '../plugins/client';
import { AppearanceContext, usePluginResources } from '../plugins/appearance/appearance';
import { localPlugins } from '../plugins/client';
import { railTarget } from '../plugins/model';
import { pluginPages } from '../plugins/panels/panel-loader';
import { PluginRuntime, PluginStatus } from '../plugins/runtime';
import { AgentCLIUpdates } from '../features/agents/components/agent-cli-indicator';
import { GitHubProvider } from '../features/github/components/github-provider';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { RemoteStatus } from '../features/remote/components/remote-status';
import { isRemote, windowsDesktop } from '../shared/lib/remote-window';
import { ProjectAdmissionProvider } from '../features/workspace/components/add-project-menu';
import { Button } from '@/chat/ui/button';
import { PanelLoading } from '@/chat/ui/panel-loading';
import { Activity, memo, Suspense } from 'react';
import { pageSurface } from '../shared/components/page-layout';
import { useWorkerReports } from '@/chat/features/orchestration/lib/use-worker-feed';
import { useAutomationTerminals } from '@/chat/features/automations/lib/use-automation-terminals';
import { ReviewNotesContext, useReviewNotesState } from '@/chat/features/source-control/lib/use-review-notes';
import { MarkdownCommands } from '../features/markdown/components/markdown-commands';
import { WorkspaceSidebar } from '../features/sidebar/components/workspace-sidebar';
import { AwakeStatusButton } from './awake-status';

import { ExplorerDock } from '../features/files/components/explorer-dock';
import { ExplorerConfirmation } from '../features/files/components/explorer-confirmation';
import { OrchestrationStatus } from '../features/orchestration/components/status';
import { ResourceManager } from '../features/resources/components/resource-manager';
import { PortsStatusButton } from '../features/terminal/components/ports-status';
import { WorkspacePortsContext, useWorkspacePortMonitor } from '@/chat/features/terminal/lib/use-terminal-ports';
import { projectNameFor } from '@/chat/features/sidebar/lib/sidebar-projects';
import { useCallback, useLayoutEffect, useState, type CSSProperties } from 'react';
import { ArrowLeft, ArrowRight, FolderGit2, Moon, RefreshCw, Sun } from 'lucide-react';
import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { AppRail, useRailWidth } from './app-rail';
import { useActivityBar } from '../features/sidebar/components/right-activity-bar';
import { SidebarResizeHandle } from '../features/sidebar/components/sidebar-resize-handle';
import { SidebarToggleGlyph } from '../features/sidebar/components/sidebar-toggle-glyph';
import type { ChangeScope } from '@/chat/features/source-control/lib/source-control';
import { WorkbenchSurface } from '@/chat/app/workbench';
import { WorkspaceLanding } from '@/chat/features/workspace/components/workspace-landing';
import {
  WorktreeCatalogContext,
  useWorktreeCatalog,
  type WorktreeCatalog,
} from '@/chat/features/workspace/lib/use-worktree-catalog';
import { AGENT_NAMES } from '@/chat/data';
import {
  useShell,
  useShellActions,
  useShellFields,
  useSidebarSize,
  type ChatTabState,
  type WorkbenchGroup,
  type WorkbenchNode,
} from '@/chat/store';
import { activityPreferences } from '@/chat/features/sidebar/lib/activity-bar';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { cn } from '@/lib/class-names';
import * as StatusMenu from '@/chat/ui/context-menu';
import { Check } from 'lucide-react';
import { statusItemLabels, statusItems, useStatusItems } from '@/chat/app/use-status-items';
import { openKeyboardContextMenu } from '@/chat/shared/lib/keyboard-context-menu';
import { LineBlameStatus } from '../features/source-control/components/line-blame-status';
import { WorktreePopover } from '../features/workspace/components/worktree-popover';
import { NativeMenuCommands } from './native-menu-commands';

const ChatChangePanel = retryableLazy('对话变更', async () => ({
  default: (await import('../features/chat/components/chat-change-panel')).ChatChangePanel,
}));
const RightAiVaultPanel = retryableLazy('历史会话', async () => ({
  default: (await import('../features/sidebar/components/right-sidebar-ai-vault')).RightAiVaultPanel,
}));
const ClearReviewNotes = retryableDialog('清除笔记', async () => ({
  default: (await import('../features/source-control/components/review-notes-menu')).ClearReviewNotes,
}));
const WorktreeDialog = retryableLazy(
  '新建工作区',
  async () => ({ default: (await import('../features/workspace/components/workspace-board-dialog')).WorktreeDialog }),
  {
    wrapError: (alert, props) => (
      <WorktreePopover
        anchor={props.action.kind === 'create' ? props.action.anchor : undefined}
        title="新建工作区加载失败"
        onClose={props.onClose}
      >
        {alert}
      </WorktreePopover>
    ),
  },
);
const ConversationFileDialog = retryableDialog('会话文件', async () => ({
  default: (await import('../features/files/components/linked-folder-list')).ConversationFileDialog,
}));
const RightSearchPanel = retryableLazy('搜索', async () => ({
  default: (await import('../features/files/components/right-sidebar-search')).RightSearchPanel,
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
  default: (await import('../features/source-control/components/right-sidebar-source-control')).RightSourceControlPanel,
}));
const SettingsPage = retryableLazy('设置', async () => ({ default: (await settingsPage.load()).SettingsPage }), {
  preloaded: () => settingsPage.cached?.SettingsPage,
});
const PluginCenter = retryableLazy('插件中心', pluginCenterPage.load, {
  preloaded: () => pluginCenterPage.cached?.default,
  wrapError: (alert) => <div className={pageSurface}>{alert}</div>,
});
const PluginPages = retryableLazy('插件页面', async () => ({ default: (await pluginPages.load()).PluginPages }), {
  preloaded: () => pluginPages.cached?.PluginPages,
  wrapError: (alert, { target }) => (target ? <div className={pageSurface}>{alert}</div> : null),
});
const WorkspaceBoardPanel = retryableLazy(
  '工作区看板',
  async () => ({
    default: (await import('../features/workspace/components/workspace-board')).WorkspaceBoardPanel,
  }),
  {
    wrapError: (alert, props) => (
      <div
        data-workspace-board-error=""
        className="bg-background absolute inset-0 flex items-center justify-center rounded-xl p-4"
        ref={(node) => {
          node?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            props.catalog.close();
          }
        }}
      >
        {alert}
      </div>
    ),
  },
);
const SessionHandoffDialog = retryableAction(
  '会话交接',
  async () => ({
    default: (await import('../features/chat/components/session-handoff-dialog')).SessionHandoffDialog,
  }),
  { dismiss: ({ close }) => close(), anchor: ({ request }) => request.anchor },
);

function TitlebarLeft() {
  const { shell, actions } = useShellFields(
    'automationPage',
    'pluginPage',
    'settingsOpen',
    'sidebarOpen',
    'canGoBack',
    'workspaceBusy',
    'canGoForward',
  );
  const page = !!shell.automationPage || !!shell.pluginPage || shell.settingsOpen;
  const listVisible = shell.sidebarOpen && !page;
  return (
    <div className={cn('app-titlebar-left')} data-titlebar-left="">
      <div className="app-titlebar-inner">
        <div className="app-titlebar-traffic-pad" aria-hidden="true" />
        {shell.sidebarOpen && <span className="app-titlebar-name">Work</span>}
        <Button
          variant="plain"
          type="button"
          className="sidebar-toggle"
          aria-label="切换侧边栏"
          shortcut="toggle-left"
          tooltipSide="bottom"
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
            shortcut="history-back"
            tooltipSide="bottom"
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
            shortcut="history-forward"
            tooltipSide="bottom"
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
  const { shell, actions } = useShellFields('sidebarOpen', 'workspaceBusy', 'settingsOpen', 'settingsTarget');
  const { width, maxWidth } = useSidebarSize('left');
  // The titlebar keeps the saved column width even when the list is temporarily hidden.
  const leftWidth = useRailWidth() + (shell.sidebarOpen ? width : 0);
  return (
    <div
      className={pageOpen ? 'relative flex min-h-0 shrink-0' : 'app-left-column'}
      data-app-left-column=""
      data-workspace-busy={shell.workspaceBusy || undefined}
      data-sidebar-open={shell.sidebarOpen}
      style={{ '--left-column-width': `${leftWidth}px`, '--workspace-sidebar-width': `${width}px` } as CSSProperties}
    >
      {(!shell.settingsOpen || shell.settingsTarget === railTarget) && <TitlebarLeft />}
      {/* The rail stays in the same slot at the same height, including during lazy page loads. */}
      <LeftSidebarContent catalog={catalog} pageOpen={pageOpen} />
      {!pageOpen && shell.sidebarOpen && (
        <SidebarResizeHandle side="left" width={width} maxWidth={maxWidth} setWidth={actions.setSidebarWidth} />
      )}
    </div>
  );
}

const LeftSidebarContent = memo(function LeftSidebarContent({
  catalog,
  pageOpen,
}: {
  catalog: WorktreeCatalog;
  pageOpen: boolean;
}) {
  return (
    <>
      <div className="app-rail-shell">
        <div className="app-rail-spacer" />
        <AppRail />
      </div>
      <Activity mode={pageOpen ? 'hidden' : 'visible'}>
        <WorkspaceSidebar catalog={catalog} />
      </Activity>
    </>
  );
});

function findGroupById(node: WorkbenchNode, groupId: string): WorkbenchGroup | null {
  if (node.kind === 'group') return node.group.id === groupId ? node.group : null;
  return findGroupById(node.first, groupId) ?? findGroupById(node.second, groupId);
}

const RightSidebarContent = memo(function RightSidebarContent({ repository }: { repository: string }) {
  const { shell, actions } = useShellFields('rightSidebarTab', 'workspace');
  const tab = shell.rightSidebarTab;
  const { panel } = usePlugins();
  const activity = useActivityBar(panel);
  const [selection, setSelection] = useState<{ path: string; scope: ChangeScope }>();
  const scope = selection?.path === shell.workspace.path ? selection.scope : 'all';

  return (
    <>
      <div className="app-right-column" data-right-sidebar-panel-column="">
        <div className="app-right-header">
          {activity.side ? (
            <span className="text-foreground min-w-0 flex-1 truncate pl-3 text-xs font-medium">{activity.title}</span>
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
              shortcut="toggle-right"
              tooltipSide="bottom"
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
          <Suspense fallback={null}>
            {panel ? (
              <PluginPanel key={shell.workspace.path} panel={panel} />
            ) : tab === 'search' ? (
              <SearchPanel key={shell.workspace.path} />
            ) : tab === 'changes' ? (
              <RightSourceControlPanel
                loadingFallback={<PanelLoading label="源代码管理" />}
                repository={repository}
                scope={scope}
                setScope={(value) => setSelection({ path: shell.workspace.path, scope: value })}
                reveal={actions.revealInExplorer}
                key={JSON.stringify([shell.workspace.path, shell.workspace.branch, repository])}
              />
            ) : (
              <RightAiVaultPanel />
            )}
          </Suspense>
        </div>
      </div>
      {activity.side ? activity.bar : null}
    </>
  );
});

function RightSidebar({
  repository,
  visible,
  changes,
}: {
  repository: string;
  visible: boolean;
  changes: ChangePanelTarget | null;
}) {
  const { width, maxWidth } = useSidebarSize('right');
  const actions = useShellActions();
  const [{ side }] = useSidebarPreferences('work:activity-bar', activityPreferences);
  return (
    <aside
      className={
        visible
          ? 'app-right-sidebar-shell'
          : 'bg-sidebar fixed inset-y-0 right-0 z-[55] flex w-[min(440px,calc(100vw-24px))] shadow-2xl motion-safe:transition-transform motion-safe:starting:translate-x-4'
      }
      data-right-sidebar-open={visible ? '' : undefined}
      data-chat-change-drawer={!visible || undefined}
      aria-label="右侧边栏"
      style={visible ? { width: width + (side ? 40 : 0) } : undefined}
    >
      {visible && (
        <>
          <SidebarResizeHandle side="right" width={width} maxWidth={maxWidth} setWidth={actions.setRightSidebarWidth} />
          <Activity mode={changes ? 'hidden' : 'visible'}>
            <RightSidebarContent repository={repository} />
          </Activity>
        </>
      )}
      {changes && (
        <ChatChangePanel
          key={changes.tabId + changes.scope.conversationId}
          target={changes}
          loadingFallback={<PanelLoading label="对话变更" />}
        />
      )}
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
  const readingEnvironment = shell.catalogBusy || (shell.workspaceBusy && !workspace.path);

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
                {readingEnvironment ? (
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
              <RefreshCw className={cn(readingEnvironment && 'animate-spin')} />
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
        <StatusMenu.Content aria-label="自定义状态栏" className="work-menu z-[90] min-w-44 text-xs">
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
  const create = (trigger: HTMLButtonElement) => catalog.requestCreation(undefined, undefined, undefined, undefined, trigger);
  const landing = <WorkspaceLanding onCreate={create} />;
  return (
    <div className="app-card-slot relative" data-shell-card-slot="">
      <WorkbenchSurface landing={landing} />
      <MarkdownCommands />
      {catalog.open ? (
        <WorkspaceBoardPanel onLoadErrorClose={() => catalog.close()} catalog={catalog} active={shell.workspace.path} />
      ) : null}
      {catalog.creation ? (
        <WorktreeDialog
          catalog={catalog}
          action={{ kind: 'create', ...catalog.creation, enter: true }}
          active={catalog.creation.path}
          onClose={catalog.dismissCreation}
          onLoadErrorClose={catalog.dismissCreation}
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

function PendingProvider({ children }: { children: React.ReactNode }) {
  const source = usePendingSource();
  return <PendingContext value={source}>{children}</PendingContext>;
}
export function AppShell() {
  return (
    <PortProvider>
      <GitHubProvider>
        <PendingProvider>
          <AppFrame />
        </PendingProvider>
      </GitHubProvider>
    </PortProvider>
  );
}

const OrchestrationDialog = retryableDialog('任务编排', () => import('../features/orchestration/components/dialog'));
const AutomationsPage = retryableLazy('自动化', () => import('../features/automations/components/page'));
function RailPage({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell, actions } = useShellFields('settingsOpen', 'settingsSection', 'settingsTarget', 'automationPage');
  return (
    <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-clip" data-app-page-column="">
      <div className="h-(--app-header-height) shrink-0 select-none [--app-region:drag]" />
      {shell.settingsOpen && shell.settingsSection === 'plugins' && shell.settingsTarget === railTarget && localPlugins() ? (
        <PluginCenter
          onLoadErrorClose={actions.closeSettings}
          loadingFallback={
            <div className={pageSurface} aria-busy="true">
              <PanelLoading label="插件中心" />
            </div>
          }
        />
      ) : shell.automationPage ? (
        <AutomationsPage
          catalog={catalog}
          route={shell.automationPage}
          onLoadErrorClose={actions.closeAutomations}
          loadingFallback={
            <div className={pageSurface} aria-busy="true">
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
  const changes = useState<ChangePanelTarget | null>(null);
  useAutomationTerminals();
  const catalog = useWorktreeCatalog();
  useWorkerReports(catalog);
  const { shell, actions } = useShellFields(
    'theme',
    'themeStyle',
    'transparencyEffects',
    'settingsOpen',
    'automationPage',
    'pluginPage',
    'workspace',
    'workspaceDetailsBusy',
    'conversationPreview',
    'rightSidebarOpen',
    'sidebarOpen',
    'orchestration',
    'handoffRequest',
  );
  const appearance = usePluginResources(
    shell.theme,
    actions.setPluginTheme,
    actions.notifyToast,
    shell.themeStyle,
    shell.transparencyEffects,
  );
  const { handoffRequest } = shell;
  const pageOpen = shell.settingsOpen || !!shell.automationPage || !!shell.pluginPage;
  const review = useReviewNotesState(catalog.byPath.get(shell.workspace.path)?.id);
  return (
    <div
      className={cn('app-layout', shell.theme === 'dark' && 'dark')}
      data-windows={windowsDesktop || undefined}
      data-theme={shell.theme}
      data-theme-style={shell.themeStyle}
      data-workspace-details-busy={shell.workspaceDetailsBusy || undefined}
    >
      <AppearanceContext value={appearance}>
        <ProjectAdmissionProvider catalog={catalog}>
          <NativeMenuCommands catalog={catalog} />
          <div className="app-shell-frame app-layout-frame" data-shell-card="">
            <WorktreeCatalogContext value={catalog}>
              <ReviewNotesContext value={review}>
                <ChangePanelContext value={changes}>
                  <ExplorerDock>
                    <div className="app-shell-main">
                      <div className="app-shell-row">
                        <AppLeftColumn catalog={catalog} pageOpen={pageOpen} />
                        {/* Keep connected pages alive after first use, including their iframe and draft state. */}
                        {localPlugins() && (shell.pluginPage || pluginPages.cached) && (
                          <PluginPages
                            target={shell.pluginPage}
                            onLoadErrorClose={actions.closePluginPage}
                            loadingFallback={shell.pluginPage ? <PanelLoading label="插件页面" /> : null}
                          />
                        )}
                        {!shell.pluginPage && pageOpen && <RailPage catalog={catalog} />}
                        <Activity mode={pageOpen ? 'hidden' : 'visible'}>
                          <WorkspaceContent catalog={catalog} />
                        </Activity>
                      </div>
                    </div>
                    {!pageOpen && review.confirmation && <ClearReviewNotes onLoadErrorClose={review.dismiss} />}
                    {!pageOpen && shell.conversationPreview && (
                      <ConversationFileDialog
                        preview={shell.conversationPreview}
                        onLoadErrorClose={actions.closeConversationPreview}
                      />
                    )}
                    {(shell.rightSidebarOpen || changes[0]) && (
                      <Activity mode={pageOpen ? 'hidden' : 'visible'}>
                        <RightSidebar
                          changes={changes[0]}
                          visible={shell.rightSidebarOpen}
                          repository={catalog.byPath.get(shell.workspace.path)?.repository.path ?? shell.workspace.path}
                        />
                      </Activity>
                    )}
                  </ExplorerDock>
                </ChangePanelContext>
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
          {localPlugins() && <PluginRuntime catalog={catalog} />}
          {shell.orchestration && (
            <OrchestrationDialog
              seed={shell.orchestration}
              catalog={catalog}
              onLoadErrorClose={() => actions.closeOrchestration()}
            />
          )}
          {handoffRequest && (
            <SessionHandoffDialog
              key={handoffRequest.nonce}
              request={handoffRequest}
              close={() => actions.consumeSessionHandoff(handoffRequest.nonce)}
              onLoadErrorClose={() => actions.consumeSessionHandoff(handoffRequest.nonce)}
            />
          )}
          <ExplorerConfirmation />
        </ProjectAdmissionProvider>
      </AppearanceContext>
      <Toast />
    </div>
  );
}
