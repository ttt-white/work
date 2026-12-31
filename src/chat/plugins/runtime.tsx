import { actionPopoverAnchor } from '../shared/lib/action-popover';
import { retryableAction, retryableDialog } from '../shared/components/retryable-lazy';
import type { PluginFile } from './workspace/document';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  events,
  PluginService,
  type PluginRequest,
  type PluginRef,
  type PluginSignal,
  type PluginStatus as Status,
} from '@/mygo';
import { useShell } from '../store';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { PageState } from '../ui/page-state';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import type { WorktreeCatalog } from '../features/workspace/lib/use-worktree-catalog';
import { useRailPreferences } from '../features/sidebar/lib/use-rail-preferences';
import { pluginCenterPage, settingsPage } from '../app/page-loader';
import { suggestSearch } from './market/suggestion-preferences';
import { IS_MAC, pluginMarketShortcut, shortcutCovered, workbenchShortcutTargetAllows } from '../shared/lib/workbench-shortcuts';
import { shortcutAction } from '../shared/lib/keyboard-bindings';
import { preloadMarket } from './market/market-loader';
import {
  ensureWorkerStarted,
  getPlugins,
  selectPanel,
  onPluginIntent,
  pluginError,
  refreshPlugins,
  requestPlugin,
  usePlugins,
  type ActionIntent,
  type BuildIntent,
  type PluginIntent,
  type TaskIntent,
} from './client';
import {
  activePlugins,
  contributionKey,
  contributions,
  featureEnabled,
  pluginRef,
  railTarget,
  shortcutMatches,
  versionKey,
} from './model';
import { useApproval } from './workspace/review';
import { AGENT_ORDER } from '../data';
import { useEditorPreferences } from '../features/editor/lib/editor-preferences';
import { usePluginAppearance } from './appearance/appearance';
import { cn } from '@/lib/class-names';
import { pluginIcons } from './appearance/icons';
import type { Extension } from './model';
import { usePluginExecutions } from './workspace/use-plugin-executions';

const DocumentSurface = retryableAction('插件文档', () => import('./workspace/document'), {
  dismiss: ({ close }) => close(),
  anchor: ({ file }) => file.anchor,
  modal: ({ file }) => !!file.doc,
});
const BuildEditor = retryableDialog(
  '插件自动化',
  () => import('../features/automations/components/editor'),
  ({ close }) => close(),
);
const PluginTask = retryableDialog(
  '插件任务',
  () => import('./workspace/task'),
  ({ close }) => close(),
);
function StatusItem({
  extension: { manifest, item },
  initial,
  running,
  commandEnabled,
}: {
  extension: Extension;
  initial: Status | undefined;
  running: boolean;
  commandEnabled: boolean;
}) {
  const [patch, update] = useState<Partial<Status>>({});
  useEffect(() => {
    if (!running) return;
    return events.pluginSignaled.on((signal) => {
      if (signal.type !== 'statusBar.update' || signal.key !== manifest.key || signal.hash !== manifest.hash) return;
      const data = JSON.parse(signal.data) as Status;
      if (data.id === item.id) update((prev) => ({ ...prev, ...data }));
    });
  }, [running, manifest.key, manifest.hash, item.id]);
  const value = { ...item, ...initial, ...patch };
  const Icon = Object.hasOwn(pluginIcons, value.icon) ? pluginIcons[value.icon] : undefined;
  if (value.visible === false || (!value.text && !Icon)) return null;
  const command = commandEnabled && manifest.items.find((c) => c.kind === 'commands' && c.id === item.command);
  const tone = cn(
    value.tone === 'success' && 'text-status-success',
    value.tone === 'warning' && 'text-amber-700 dark:text-amber-300',
    value.tone === 'danger' && 'text-destructive',
    value.tone === 'accent' && 'text-action-text',
  );
  const content = (
    <span className={cn('flex max-w-44 items-center gap-1', tone)}>
      {Icon && <Icon className="size-3.5 shrink-0" />}
      <span className="truncate">{value.text}</span>
    </span>
  );
  return command ? (
    <Button
      variant="plain"
      aria-label={value.text || value.tooltip || command.title}
      tooltip={value.tooltip || command.title}
      className="app-status-btn"
      onClick={() => requestPlugin({ kind: 'command', manifest, item: command })}
    >
      {content}
    </Button>
  ) : value.tooltip ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="app-status-item" tabIndex={0}>
          {content}
        </span>
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>{value.tooltip}</TooltipContent>
    </Tooltip>
  ) : (
    <span className="app-status-item">{content}</span>
  );
}
export function PluginStatus({ side }: { side: 'left' | 'right' }) {
  const { snapshot } = usePlugins();
  return (
    <>
      {contributions(snapshot, 'statusBarItems').map((ext) => {
        const { manifest, item } = ext;
        if ((item.alignment === 'left' ? 'left' : 'right') !== side) return null;
        const i = snapshot?.installed.find((i) => i.current.manifest.key === manifest.key);
        return (
          <StatusItem
            key={[versionKey(manifest), item.id, i?.running, snapshot?.epoch].join('/')}
            extension={ext}
            commandEnabled={!!i && featureEnabled(i, 'commands', item.command)}
            running={!!i?.running}
            initial={i?.status?.find((v) => v.id === item.id)}
          />
        );
      })}
    </>
  );
}
function useEnvironment(branch: string) {
  const { snapshot } = usePlugins();
  const { font } = usePluginAppearance();
  const prefs = useEditorPreferences();
  const identity = snapshot?.identity,
    epoch = snapshot?.epoch;
  const family = font || prefs.family.trim() || 'ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, monospace';
  const fontSize = prefs.fontSize ?? 14;
  const typography = JSON.stringify({
    fontFamily: family,
    cssFontFamily: family,
    fontSize,
    fontWeight: 'normal',
    lineHeight: Math.round(fontSize * 1.5),
    fontLigatures: false,
    wordWrap: prefs.wordWrap ? 'on' : 'off',
    minimap: prefs.minimap,
  });
  useEffect(() => {
    if (epoch !== undefined && identity !== undefined)
      void PluginService.event(identity, epoch, 'editor.typography.changed', typography).catch(() => {});
  }, [identity, epoch, typography]);
  useEffect(() => {
    if (epoch !== undefined && identity !== undefined)
      void PluginService.event(identity, epoch, 'workspace.changed', '{}').catch(() => {});
  }, [identity, epoch, branch]);
}
export function PluginRuntime({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell, actions } = useShell();
  const [{ showPlugins }] = useRailPreferences();
  const { snapshot, panel: selectedPanel } = usePlugins();
  const { approve, dialog, dismiss } = useApproval();
  useEnvironment(shell.workspace.branch);
  usePluginExecutions();
  const [file, setFile] = useState<PluginFile>();
  const [build, showBuild] = useState<BuildIntent | ActionIntent>();
  const [task, showTask] = useState<{ intent: TaskIntent; key: number }>();
  const serial = useRef(0);
  const busy = useRef(false);
  const path = shell.workspace.path;
  const viewingWorker = useEffectEvent((ref: PluginRef) => {
    if (path !== ref.project || snapshot?.epoch !== ref.epoch || snapshot.identity !== ref.identity) return false;
    if (shell.pluginPage) return shell.pluginPage.scope.key === ref.key && shell.pluginPage.scope.hash === ref.hash;
    return (
      !shell.settingsOpen &&
      !shell.automationPage &&
      shell.rightSidebarOpen &&
      selectedPanel?.manifest.key === ref.key &&
      selectedPanel.manifest.hash === ref.hash
    );
  });
  useEffect(() => {
    return events.pluginsChanged.on(() => void refreshPlugins());
  }, []);
  const starting = shell.workspaceView === 'starting';
  useEffect(() => {
    // A pending selection still has the previous project identity. Wait for
    // the accepted selection before requesting its plugin permissions.
    if (!starting && !shell.workspaceBusy) void refreshPlugins();
  }, [starting, path, shell.workspace.branch, shell.workspaceBusy]);
  // Commit the rail selection and the usable search field in the same render.
  // Cards and details can arrive later without replacing the field.
  const [opening, setOpening] = useState<{
    path: string;
    page: typeof shell.automationPage | typeof shell.pluginPage;
    settings: boolean;
    rail: boolean;
    search: string;
    failed?: boolean;
  }>();
  const showMarket = useEffectEvent((rail: boolean, search: string) => {
    setOpening(undefined);
    suggestSearch(search);
    actions.openSettings('plugins', null, rail ? railTarget : undefined);
  });
  const openMarket = useEffectEvent((rail: boolean, search = '') => {
    preloadMarket();
    if (rail ? pluginCenterPage.cached : settingsPage.cached) {
      showMarket(rail, search);
    } else {
      setOpening({ path, page: shell.automationPage ?? shell.pluginPage, settings: shell.settingsOpen, rail, search });
    }
  });
  useEffect(() => {
    function builtin(action: string) {
      switch (action) {
        case 'worktree.history.back':
          return actions.goBack();
        case 'worktree.history.forward':
          return actions.goForward();
        case 'sidebar.left.toggle':
          return actions.toggleSidebar();
        case 'workspace.openBoard':
          actions.returnToWorkspaces();
          if (!catalog.open) catalog.toggle();
          return;
        case 'view.tasks':
          return actions.openAutomations();
        case 'sidebar.right.toggle':
          return actions.toggleRightSidebar();
        case 'sidebar.explorer.toggle':
          return actions.toggleExplorer();
        case 'sidebar.search.toggle':
          return actions.toggleRightSidebarTab('search');
        case 'sidebar.sourceControl.toggle':
          return actions.toggleRightSidebarTab('changes');
        case '':
          return;
        default:
          throw new Error('不支持此命令');
      }
    }
    async function handle(intent: PluginIntent) {
      const anchor = (intent.kind === 'create' && intent.anchor) || actionPopoverAnchor();
      const state = getPlugins(),
        m = intent.manifest;
      const install = activePlugins(state).find((i) => versionKey(i.current.manifest) === versionKey(m));
      if (!state || state.project !== path || !install) throw new Error('插件或项目已变化，请重试');
      if (
        intent.kind === 'task'
          ? !featureEnabled(install, 'chat', intent.task.id)
          : intent.kind !== 'worker' &&
            !featureEnabled(install, intent.kind === 'page' ? 'leftSidebar' : intent.item.kind, intent.item.id)
      )
        throw new Error('该功能已关闭，请在插件详情中启用');
      const ref = pluginRef(state, m);
      const startWorker = () => ensureWorkerStarted(ref, install);
      function openPanel(id: string, page = false) {
        const current = getPlugins();
        const live = activePlugins(current).find((i) => versionKey(i.current.manifest) === versionKey(m));
        const panel = live?.current.manifest.items.find((item) => item.kind === 'panels' && item.id === id);
        if (
          !panel ||
          !live ||
          !featureEnabled(live, page ? 'leftSidebar' : 'panels', id) ||
          !current ||
          current.project !== ref.project ||
          current.epoch !== ref.epoch ||
          current.identity !== ref.identity ||
          (intent.kind === 'command' && m.main && !live.running)
        )
          throw new Error('插件或项目已变化，请重新打开面板');
        if (page) {
          if (!panel.leftSidebarTitle) throw new Error('此面板未声明左侧菜单');
          if (catalog.open) catalog.close();
          actions.openPluginPage({ panel: id, scope: ref });
          return;
        }
        if (shell.settingsOpen || shell.automationPage || shell.pluginPage) actions.returnToWorkspaces();
        selectPanel(contributionKey(m, panel));
        actions.setRightSidebarOpen(true);
      }
      switch (intent.kind) {
        case 'pluginAutomation':
        case 'build':
          if (
            !install.trusted ||
            !install.running ||
            ref.project !== intent.scope.project ||
            ref.identity !== intent.scope.identity ||
            ref.epoch !== intent.scope.epoch
          )
            throw new Error('插件或项目已变化，请重新选择');
          showBuild(intent);
          return;
        case 'task':
          if (intent.project !== path) throw new Error('项目已切换');
          showTask({ intent, key: ++serial.current });
          return;
        case 'page':
        case 'panel':
          // Commit navigation once, before activation. Finishing a start must never
          // reopen a closed panel or override the user's next selection.
          openPanel(intent.item.id, intent.kind === 'page');
          if (m.main && install.trusted && !install.workerRecovery?.paused) {
            try {
              await startWorker();
            } catch (error) {
              if (viewingWorker(ref)) throw error;
            }
          }
          return;
        case 'create':
          setFile({ intent, scope: ref, branch: shell.workspace.branch, anchor });
          return;
        case 'open': {
          const branch = shell.workspace.branch;
          const request = await approve(m, ref, { kind: 'open', path: intent.path, command: intent.item.id, branch });
          if (!request) return;
          if (intent.item.frame === 'isolated') {
            await PluginService.openIsolated(request.id);
            return;
          }
          const doc = await PluginService.document(request.id, 'open');
          setFile({ intent, scope: ref, branch, doc });
          return;
        }
        case 'worker':
          await startWorker();
          return;
        case 'command': {
          if (!intent.item.action && !(await startWorker())) return;
          const request = await approve(m, ref, { kind: 'command', command: intent.item.id });
          if (!request) return;
          const action = await PluginService.command(request.id);
          if (action.startsWith('panel:')) openPanel(action.slice(6));
          else builtin(action);
          return;
        }
      }
    }
    async function proposal(signal: PluginSignal) {
      if (signal.type === 'approval.closed') {
        dismiss(signal.data);
        return;
      }
      if (signal.type !== 'approval.requested') return;
      const { Scope: scope, Request: request } = JSON.parse(signal.data) as { Scope: PluginRef; Request: PluginRequest };
      const current = getPlugins();
      const install = activePlugins(current).find(
        (i) => i.running && i.current.manifest.key === signal.key && i.current.manifest.hash === signal.hash,
      );
      if (
        !current ||
        !install ||
        scope.key !== signal.key ||
        scope.hash !== signal.hash ||
        scope.project !== path ||
        scope.epoch !== current.epoch ||
        scope.identity !== current.identity
      ) {
        await PluginService.cancel(request.id);
        return;
      }
      const op = request.operation;
      if (!(await approve(install.current.manifest, scope, op, request))) return;
      try {
        switch (op.kind) {
          case 'terminal':
          case 'agentTerminal': {
            const agent = AGENT_ORDER.find((a) => a === op.agent);
            if (op.kind === 'agentTerminal' && !agent) throw new Error('智能体不可用');
            actions.openTerminalTab({
              workspacePath: scope.project,
              pluginRequest: request.id,
              title: install.current.manifest.name,
              ...(agent && {
                agent,
                model: op.model ?? '',
                handoff: { prompt: op.prompt ?? '', effort: op.effort ?? '', fast: !!op.fast },
              }),
            });
            return;
          }
          case 'action':
            builtin(await PluginService.command(request.id));
            return;
          case 'showFile': {
            const file = await PluginService.command(request.id);
            if (getPlugins()?.epoch !== scope.epoch || getPlugins()?.identity !== scope.identity) throw new Error('工作区已变更');
            actions.returnToWorkspaces();
            actions.openFile(file, undefined, undefined, 'permanent');
            return;
          }
          case 'automation': {
            const saved = await PluginService.saveTask(request.id);
            actions.openAutomations(saved.id);
            return;
          }
          case 'deleteAutomation':
            await PluginService.deleteTask(request.id);
            actions.notifyToast('自动化已删除');
            return;
          default:
            throw new Error('此插件操作不可用');
        }
      } catch (e) {
        void PluginService.cancel(request.id).catch(() => {});
        throw e;
      }
    }
    const off = events.pluginSignaled.on((signal) => void proposal(signal).catch((e) => actions.notifyToast(pluginError(e))));
    const remove = onPluginIntent((intent) => {
      if (intent.kind === 'market') {
        openMarket(true, intent.search);
        return true;
      }
      const navigation = intent.kind === 'page' || intent.kind === 'panel';
      if (
        (!navigation && (busy.current || !!build)) ||
        ((intent.kind === 'build' || intent.kind === 'pluginAutomation') &&
          (task || shell.orchestration || shell.workspaceBusy || !path)) ||
        (intent.kind === 'task' &&
          (intent.destination || intent.scope) &&
          (task || shell.orchestration || shell.workspaceBusy || !path))
      )
        return false;
      if (!navigation) busy.current = true;
      void handle(intent)
        .catch((e) => actions.notifyToast(pluginError(e)))
        .finally(() => {
          if (!navigation) busy.current = false;
        });
      return true;
    });
    return () => {
      off();
      remove();
    };
  }, [
    actions,
    approve,
    dismiss,
    catalog,
    path,
    shell.workspace.branch,
    shell.settingsOpen,
    shell.automationPage,
    shell.pluginPage,
    shell.orchestration,
    shell.workspaceBusy,
    build,
    task,
  ]);
  if (
    opening &&
    ((!opening.rail && showPlugins) ||
      path !== opening.path ||
      (shell.automationPage ?? shell.pluginPage) !== opening.page ||
      shell.settingsOpen !== opening.settings)
  ) {
    setOpening(undefined);
  }
  useEffect(() => {
    if (!opening || opening.failed) return;
    let active = true;
    const cancel = () => {
      active = false;
      setOpening(undefined);
    };
    const key = (event: KeyboardEvent) => {
      if (!event.repeat && !pluginMarketShortcut(event) && !['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) cancel();
    };
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('input', cancel, true);
    window.addEventListener('blur', cancel);
    const page = opening.rail ? pluginCenterPage : settingsPage;
    void page.load().then(
      () => {
        if (!active) return;
        showMarket(opening.rail, opening.search);
      },
      () => {
        if (!active) return;
        if (opening.rail) return setOpening({ ...opening, failed: true });
        cancel();
        actions.notifyToast('无法打开插件设置，请重试。');
      },
    );
    return () => {
      active = false;
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('input', cancel, true);
      window.removeEventListener('blur', cancel);
    };
  }, [actions, opening]);
  useEffect(() => {
    const bindings = contributions(snapshot, 'keybindings');
    function keydown(event: KeyboardEvent) {
      const market = pluginMarketShortcut(event);
      if (
        (!market && (!bindings.length || shell.settingsOpen || shell.automationPage || shell.pluginPage)) ||
        event.repeat ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !workbenchShortcutTargetAllows(event) ||
        (event.target instanceof Element && event.target.closest('.xterm,.monaco-editor')) ||
        shortcutCovered() ||
        document.querySelector('[role=listbox]:not([aria-hidden=true]):not([data-state=closed])')
      )
        return;
      if (market) {
        event.preventDefault();
        openMarket(showPlugins);
        return;
      }
      // Work owns its configured bindings even when the plugin listener was registered first.
      if (shortcutAction(event)) return;
      const matches = bindings.filter(({ item }) => shortcutMatches(item.key, event, IS_MAC));
      if (matches.length !== 1) return;
      const { manifest, item } = matches[0]!;
      const command = manifest.items.find((c) => c.kind === 'commands' && c.id === item.command);
      if (!command || (!path && (command.when === 'workspace' || item.when === 'workspace'))) return;
      event.preventDefault();
      requestPlugin({ kind: 'command', manifest, item: command });
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [actions, showPlugins, snapshot, path, shell.settingsOpen, shell.automationPage, shell.pluginPage]);
  const validFile =
    file &&
    file.scope.project === path &&
    snapshot?.epoch === file.scope.epoch &&
    snapshot.identity === file.scope.identity &&
    activePlugins(snapshot).some(
      (i) =>
        i.current.manifest.hash === file.scope.hash &&
        i.current.manifest.key === file.scope.key &&
        featureEnabled(i, file.intent.item.kind, file.intent.item.id),
    );
  if (file && !validFile && !file.detached) setFile({ ...file, detached: true });
  return (
    <>
      {dialog}
      {opening?.failed ? (
        <Dialog open onOpenChange={(open) => !open && setOpening(undefined)}>
          <DialogContent aria-describedby={undefined} showClose={false} className="max-w-sm">
            <DialogTitle className="sr-only">插件中心加载失败</DialogTitle>
            <PageState state="error" title="插件中心加载失败" description="请重试加载。当前工作区仍可使用。">
              <Button type="button" variant="outline" size="sm" onClick={() => setOpening({ ...opening, failed: false })}>
                重试
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setOpening(undefined)}>
                关闭
              </Button>
            </PageState>
          </DialogContent>
        </Dialog>
      ) : (
        opening && (
          <div
            role="status"
            aria-label={opening.rail ? '正在打开插件中心' : '正在打开插件设置'}
            className="motion-safe:animate-in motion-safe:fade-in pointer-events-none fixed inset-x-0 top-(--app-header-height) z-50 motion-safe:[animation-delay:180ms] motion-safe:[animation-fill-mode:backwards]"
          >
            <div className="plugin-skeleton-bar h-0.5" />
          </div>
        )
      )}
      {file && <DocumentSurface file={file} close={() => setFile(undefined)} />}
      {build && (
        <BuildEditor
          draft={build.kind === 'build' ? { build } : { actionIntent: build }}
          catalog={catalog}
          close={() => showBuild(undefined)}
          saved={(result) => {
            showBuild(undefined);
            actions.openAutomations(result.id);
          }}
        />
      )}
      {task && snapshot && (
        <PluginTask key={task.key} catalog={catalog} intent={task.intent} snapshot={snapshot} close={() => showTask(undefined)} />
      )}
    </>
  );
}
