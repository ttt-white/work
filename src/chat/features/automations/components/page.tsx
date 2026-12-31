import { usePlugins, localPlugins } from '@/chat/plugins/client';
import { automationActions } from '@/chat/features/automations/lib/automation-actions';
import { Boxes } from 'lucide-react';
import { isRemote } from '@/chat/shared/lib/remote-window';
import { automationPageHeader, PageHeader, pageSurface } from '../../../shared/components/page-layout';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { retryableDialog } from '../../../shared/components/retryable-lazy';
import { ChevronRight, Ellipsis, LoaderCircle, Pause, Pencil, Play, Plus, RefreshCw, Square, Trash2, X } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AGENT_ORDER } from '@/chat/data';
import { listedAt, runState } from '@/chat/features/automations/lib/automations';
import { automationParent, type AutomationLocation } from '@/chat/features/automations/lib/automation-navigation';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { AppService, events, type Automation, type AutomationRun } from '@/mygo';
import { ContextMenu, type ContextMenuItem, type ContextMenuState } from '../../../shared/components/context-menu';
import { RunDetail, TaskDetail } from './details';
import type { EditorDraft } from './editor';
import { Tab, TaskList } from './listing';
import { RunHistory, TaskHistory } from './runs';
import { DeleteAutomationDialog } from './dialogs';
import { automationHost, gutter, message } from './shared';

const deletePreferences = (raw: unknown) => ({ skip: (raw as { skip?: boolean } | null)?.skip === true });
const loadEditor = () => import('./editor');
const Editor = retryableDialog('自动化编辑器', loadEditor, ({ close }) => close());
const preloadEditor = () => void loadEditor().catch(() => {});
const load = (signal: AbortSignal) => AppService.listAutomations.with({ signal })();
const emptyTasks: Automation[] = [],
  emptyRuns: AutomationRun[] = [];
export default function AutomationsPage({ catalog, route }: { catalog: WorktreeCatalog; route: AutomationLocation }) {
  const { shell, actions } = useShell();
  const [deletePreference, setDeletePreference] = useSidebarPreferences('work:automations:delete', deletePreferences);
  const [version, bump] = useState(0),
    [now, tick] = useState(Date.now);
  const refresh = useCallback(() => {
    tick(Date.now());
    bump((v) => v + 1);
  }, []);
  const { value: latest, error, loading } = useScopedRead(isMyGo(), load, version);
  const [lastSnapshot, retainSnapshot] = useState(latest);
  if (latest && latest !== lastSnapshot) retainSnapshot(latest);
  const value = latest ?? lastSnapshot;
  // A remote list refresh can lag behind a successful write. Use the host's
  // returned revision immediately, until the next list request succeeds.
  const retainTask = (next: Automation) => {
    retainSnapshot((previous) => {
      if (!previous) return previous;
      const tasks = previous.automations;
      const automations = tasks.some((item) => item.id === next.id)
        ? tasks.map((item) => (item.id === next.id ? next : item))
        : [...tasks, next];
      return { ...previous, automations };
    });
  };
  const { dashboard, history } = route;
  const [editor, edit] = useState<EditorDraft | null>(null),
    [deletion, remove] = useState<Automation | null>(null),
    [menu, context] = useState<ContextMenuState | null>(null);
  const [busy, working] = useState(false),
    pending = useRef(false),
    [notice, notify] = useState('');
  const editButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null),
    lastFocus = useRef<HTMLElement | null>(null);
  const { snapshot } = usePlugins();
  const workers = useMemo(() => automationActions(snapshot).filter((c) => c.handler === 'worker.run' && !c.disabled), [snapshot]);
  const builds = useMemo(
    () => automationActions(snapshot).filter((c) => c.handler === 'build.pipeline' && !c.disabled),
    [snapshot],
  );
  const tasks = value?.automations ?? emptyTasks;
  const runs = useMemo(
    () =>
      value?.runs?.slice().sort((a, b) => listedAt(b) - listedAt(a) || b.createdAt - a.createdAt || b.number - a.number) ??
      emptyRuns,
    [value?.runs],
  );
  const run = runs.find((r) => r.id === route.runId),
    task = tasks.find((t) => t.id === (route.taskId || run?.automationId));
  const taskRuns = useMemo(() => (task ? runs.filter((r) => r.automationId === task.id) : emptyRuns), [task, runs]);
  // A successful agent run keeps its result while the background build is still cancellable.
  const canCancel = (r: AutomationRun, owner: Automation | undefined) =>
    runState(r) === 'running' ||
    (!!(owner?.config.buildPlan || owner?.config.pluginPlan) && r.pluginResult === '正在执行插件动作…');
  const stopLabel = (r: AutomationRun) =>
    r.status === 'completed'
      ? tasks.find((t) => t.id === r.automationId)?.config.pluginPlan
        ? '停止插件动作'
        : '停止构建跟踪'
      : '取消运行';
  const active = taskRuns.find((r) => canCancel(r, task));
  const root = !route.taskId && !route.runId;
  const missing = !loading && !!value && !root && (!task || (!!route.runId && !run));
  const unavailable = useMemo(
    () =>
      new Set(
        tasks
          .filter(({ config: c }) => {
            if (c.surface === 'build' || c.surface === 'plugin')
              return (
                !shell.workspace.recent.some((p) => p.path === c.projectPath) ||
                (!!snapshot &&
                  !(c.surface === 'plugin' ? workers : builds).some((b) => b.value === c.pluginAction && b.hash === c.pluginHash))
              );
            const agent = AGENT_ORDER.find((a) => a === c.agent);
            // An empty catalog may still be probing. The scheduler resolves the default model at launch.
            if (
              !agent ||
              (c.model &&
                !shell.catalogBusy &&
                shell.catalog[agent].length &&
                !shell.catalog[agent].some((m) => m.value === c.model))
            )
              return true;
            if (!shell.workspace.recent.some((p) => p.path === c.projectPath)) return true;
            if (catalog.loading) return false;
            if (c.workspaceMode === 'existing' && c.projectPath === c.workspacePath) return false;
            const board = catalog.data?.boards.find((b) => b.repositoryPath === c.projectPath);
            return !board || (c.workspaceMode === 'existing' && !board.worktrees.some((t) => t.path === c.workspacePath));
          })
          .map((t) => t.id),
      ),
    [tasks, builds, workers, snapshot, shell.catalog, shell.catalogBusy, shell.workspace.recent, catalog.loading, catalog.data],
  );
  useEffect(() => {
    if (!isMyGo()) return;
    const off = events.automationsChanged.on(refresh);
    window.addEventListener('focus', refresh);
    if (isRemote) window.addEventListener('work:reconnected', refresh);
    const timer = window.setInterval(() => tick(Date.now()), 10000);
    return () => {
      off();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('work:reconnected', refresh);
      window.clearInterval(timer);
    };
  }, [refresh]);
  useLayoutEffect(() => {
    if (editor && shell.toast && !shell.toast.canUndo) actions.dismissToast();
  }, [editor, shell.toast, actions]);
  const go = (taskId = '', runId = '', returning = false) => {
    notify('');
    actions.navigateAutomation(
      route,
      { taskId, runId, dashboard, history: !!taskId && taskId === route.taskId && history },
      returning,
    );
  };
  const showDashboard = (dashboard: boolean) => actions.navigateAutomation(route, { ...route, dashboard });
  const showHistory = (history: boolean) => actions.navigateAutomation(route, { ...route, history });
  const openTask = (item: Automation) =>
    actions.navigateAutomation(route, { taskId: item.id, runId: '', dashboard: false, history: false });
  const openRun = (item: AutomationRun) => go(route.taskId, item.id);
  const back = () => {
    const parent = automationParent(route);
    if (parent) actions.navigateAutomation(route, parent, true);
    else actions.closeAutomations();
  };
  const previous = useRef<AutomationLocation | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = route;
    const page = heading.current?.closest('main');
    if (!page || !heading.current) return;
    const selector =
      from?.runId && !route.runId && (dashboard || route.taskId)
        ? '[data-run-row="' + CSS.escape(from.runId) + '"], [data-recent-run="' + CSS.escape(from.runId) + '"]'
        : from?.taskId && root && !dashboard
          ? '[data-automation-row="' + CSS.escape(from.taskId) + '"]'
          : '';
    const target = selector
      ? [...page.querySelectorAll<HTMLElement>(selector)].find((node) => node.getClientRects().length)
      : null;
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    } else if (
      !from ||
      from.taskId !== route.taskId ||
      from.runId !== route.runId ||
      from.history !== route.history ||
      !page.contains(document.activeElement)
    ) {
      heading.current.focus({ preventScroll: true });
    }
  }, [route, dashboard, root]);
  useEffect(() => {
    if (menu || editor || deletion) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        document.querySelector('[data-slot="popover-content"],[role="dialog"],[role="menu"]')
      )
        return;
      event.preventDefault();
      back();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  });
  const execute = async (operation: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    working(true);
    notify('');
    try {
      await operation();
    } catch (cause) {
      notify(message(cause));
    } finally {
      pending.current = false;
      working(false);
      refresh();
    }
  };
  const start = (t: Automation, source = '') =>
    void execute(async () => {
      const next = await AppService.runAutomation(t.id, t.revision, source);
      if (root && dashboard) go('', next.id);
      else if (root || route.taskId) go(t.id, next.id);
      else go('', next.id);
    });
  const toggle = (t: Automation) =>
    void execute(async () => {
      retainTask(await AppService.setAutomationEnabled(t.id, t.revision, !t.config.enabled));
    });
  const cancel = (r: AutomationRun) => void execute(() => AppService.cancelAutomationRun(r.id));
  const [selectedTask, selectTask] = useState('');
  const saved = (next: Automation) => {
    retainTask(next);
    selectTask(next.id);
    edit(null);
    refresh();
    if (!root) go(next.id);
    else notify('');
    actions.notifyToast('已保存自动化“' + next.config.name + '”');
  };
  const confirmDelete = (t: Automation, remember = false) =>
    void execute(async () => {
      try {
        await AppService.deleteAutomation(t.id, t.revision);
        if (remember) setDeletePreference({ skip: true });
        if (!root) go();
      } finally {
        remove(null);
      }
    });
  const options = (t: Automation, el: HTMLElement, x?: number, y?: number) => {
    const rect = el.getBoundingClientRect();
    const current = runs.find((r) => r.automationId === t.id && canCancel(r, t));
    lastFocus.current = el;
    const editAction: ContextMenuItem = {
      id: 'edit',
      label: '编辑',
      icon: <Pencil />,
      disabled: busy,
      onSelect: () => edit({ task: t }),
    };
    const toggleAction: ContextMenuItem = {
      id: 'toggle',
      label: t.config.enabled ? '暂停' : '恢复',
      icon: t.config.enabled ? <Pause /> : <Play />,
      disabled: busy,
      onSelect: () => toggle(t),
    };
    const items: ContextMenuItem[] = [];
    if (root) {
      items.push(
        current
          ? { id: 'cancel', label: stopLabel(current), icon: <Square />, disabled: busy, onSelect: () => cancel(current) }
          : { id: 'run', label: '立即运行', icon: <Play />, disabled: busy || unavailable.has(t.id), onSelect: () => start(t) },
        editAction,
        toggleAction,
      );
    } else if (!editButton.current?.getClientRects().length) {
      items.push(toggleAction, editAction);
    }
    if (items.length) items.push({ id: 'sep', kind: 'separator' });
    items.push({
      id: 'delete',
      label: root ? '删除' : '删除自动化',
      icon: <Trash2 />,
      disabled: busy || !!current,
      destructive: true,
      onSelect: () => (deletePreference.skip ? confirmDelete(t) : remove(t)),
    });
    context({
      x: x ?? Math.max(8, rect.right - 192),
      y: y ?? rect.bottom + 3,
      width: 192,
      label: '自动化操作',
      items,
    });
  };
  const tabs = (
    <>
      <Tab selected={!dashboard} select={() => showDashboard(false)}>
        自动化
      </Tab>
      <Tab selected={dashboard} select={() => showDashboard(true)}>
        运行
      </Tab>
    </>
  );
  const title = root
    ? '自动化'
    : route.runId
      ? run
        ? '运行 #' + run.number
        : '运行详情'
      : history
        ? '执行'
        : task?.config.name || '自动化详情';
  const warning = error || notice || value?.warning;
  const refreshLabel = dashboard ? '刷新运行' : '刷新自动化';
  const pauseLabel = task?.config.enabled ? '暂停' : '恢复';
  const busyRun = !!task && (busy || !!active || unavailable.has(task.id));
  const openHistory = () => showHistory(true);
  return (
    <main aria-label="自动化" data-rail-page="" className={cn(pageSurface, '@container')}>
      <PageHeader data-rail-page-header="" divided={!root} className={cn(automationPageHeader, root && 'border-b-0')}>
        <nav aria-label="自动化面包屑导航" className={cn('flex min-w-0 flex-1 items-center text-sm', root ? 'gap-2.5' : 'gap-1')}>
          {!root && (
            <>
              <Button
                variant="plain"
                className="text-muted-foreground hover:bg-accent hover:text-foreground shrink-0 rounded-sm px-1 py-0.5"
                onClick={() => go('', '', true)}
              >
                {dashboard ? '运行' : '自动化'}
              </Button>
              <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
              {(history || route.runId) && task && (
                <>
                  <Button
                    variant="plain"
                    className="text-muted-foreground hover:bg-accent hover:text-foreground max-w-[40ch] truncate rounded-sm px-1 py-0.5 @max-[28rem]:hidden"
                    onClick={() => openTask(task)}
                  >
                    {task.config.name}
                  </Button>
                  <ChevronRight className="text-muted-foreground size-3.5 shrink-0 @max-[28rem]:hidden" />
                </>
              )}
              {history && route.runId && (
                <>
                  <Button
                    variant="plain"
                    className="text-muted-foreground hover:bg-accent hover:text-foreground shrink-0 rounded-sm px-1 py-0.5 @max-[34rem]:hidden"
                    onClick={back}
                  >
                    执行
                  </Button>
                  <ChevronRight className="text-muted-foreground size-3.5 shrink-0 @max-[34rem]:hidden" />
                </>
              )}
            </>
          )}
          <h1
            aria-current="page"
            tabIndex={-1}
            ref={heading}
            data-automations-page-title=""
            className={cn(
              'min-w-0 truncate font-medium outline-none',
              root ? 'text-[15px] font-semibold tracking-tight' : 'max-w-[40ch] px-1',
            )}
          >
            {title}
          </h1>
          {root && value && !error && !value.warning && (
            <span
              data-rail-page-count=""
              className="bg-muted text-muted-foreground inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-medium tabular-nums"
            >
              {tasks.length}
            </span>
          )}
          {isRemote && <span className="text-muted-foreground max-w-[32%] truncate text-xs">{automationHost.name}</span>}
        </nav>
        {root ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="icon-sm"
              variant="ghost"
              className="size-7"
              disabled={loading || !isMyGo()}
              aria-busy={loading || undefined}
              data-rail-page-refresh=""
              aria-label={refreshLabel}
              onClick={() => {
                notify('');
                refresh();
                if (!dashboard) {
                  catalog.refresh();
                  void actions.refreshModels();
                }
              }}
            >
              {loading ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            </Button>
            {!dashboard && localPlugins() && workers.length > 0 && (
              <Button
                size="xs"
                variant="outline"
                className="h-7 gap-1.5 px-2 @max-[40rem]:w-7"
                tooltip
                aria-label="新建插件自动化"
                disabled={!value || busy}
                onPointerEnter={preloadEditor}
                onFocus={preloadEditor}
                onClick={() => edit({ pluginTask: true })}
              >
                <Boxes className="size-3.5" />
                <span className="@max-[40rem]:hidden">插件动作</span>
              </Button>
            )}
            {!dashboard && localPlugins() && !workers.length && builds.length > 0 && (
              <Button
                size="xs"
                variant="outline"
                className="h-7 gap-1.5 px-2 @max-[40rem]:w-7"
                tooltip
                aria-label="新建流水线自动化"
                disabled={!value || busy}
                onPointerEnter={preloadEditor}
                onFocus={preloadEditor}
                onClick={() => edit({ pipeline: true })}
              >
                <Boxes className="size-3.5" />
                <span className="@max-[40rem]:hidden">流水线</span>
              </Button>
            )}
            {!dashboard && (
              <Button
                size="xs"
                className="h-7 gap-1.5 px-2 has-[>svg]:px-2 @max-[40rem]:w-7"
                data-rail-page-primary=""
                tooltip
                aria-label="新建自动化"
                disabled={!value || busy}
                onPointerEnter={preloadEditor}
                onFocus={preloadEditor}
                onClick={() => edit({})}
              >
                <Plus className="size-3.5" />
                <span className="@max-[40rem]:hidden">新建自动化</span>
              </Button>
            )}
          </div>
        ) : task && !route.runId && !history ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" variant="outline" className="@max-[38rem]:hidden" disabled={busy} onClick={() => toggle(task)}>
              {task.config.enabled ? <Pause /> : <Play />}
              {pauseLabel}
            </Button>
            <Button
              size="sm"
              variant="outline"
              ref={editButton}
              className="@max-[38rem]:hidden"
              disabled={busy}
              onPointerEnter={preloadEditor}
              onFocus={preloadEditor}
              onClick={() => edit({ task })}
            >
              <Pencil />
              编辑
            </Button>
            {active ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => cancel(active)}>
                <Square />
                {stopLabel(active)}
              </Button>
            ) : (
              <span
                title={
                  unavailable.has(task.id)
                    ? task.config.surface === 'build' || task.config.surface === 'plugin'
                      ? '请检查项目、插件和授权'
                      : '请先检查工作区或智能体设置'
                    : task.config.precheck
                      ? '手动运行会跳过运行前检查'
                      : undefined
                }
              >
                <Button size="sm" disabled={busyRun} onClick={() => start(task)}>
                  <Play />
                  立即运行
                </Button>
              </span>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="自动化操作"
              aria-haspopup="menu"
              disabled={busy}
              onClick={(e) => options(task, e.currentTarget)}
            >
              <Ellipsis />
            </Button>
          </div>
        ) : null}
      </PageHeader>
      {warning && (
        <div
          role="alert"
          className={cn(
            gutter,
            'border-border bg-muted/40 flex max-h-28 shrink-0 items-center gap-3 overflow-auto border-b py-2 text-xs wrap-anywhere',
          )}
        >
          <span className="min-w-0 flex-1 select-text">{warning}</span>
          {error ? (
            <Button size="xs" variant="outline" onClick={refresh}>
              重试
            </Button>
          ) : notice ? (
            <Button variant="ghost-muted" size="icon-xs" aria-label="关闭提示" onClick={() => notify('')}>
              <X />
            </Button>
          ) : null}
        </div>
      )}
      {!isMyGo() ? (
        <p className="text-muted-foreground m-auto text-sm">请在桌面应用中使用本机自动化。</p>
      ) : !value && loading ? (
        <p role="status" className="text-muted-foreground m-auto text-sm">
          正在读取自动化…
        </p>
      ) : null}
      {value && (
        <>
          <div hidden={!root || dashboard} className="flex min-h-0 flex-1 flex-col">
            <TaskList
              tabs={tabs}
              items={tasks}
              selection={selectedTask}
              select={selectTask}
              runs={runs}
              now={now}
              unavailable={unavailable}
              create={(template) => edit(template ? { template } : {})}
              open={openTask}
              menu={options}
            />
          </div>
          <div hidden={!root || !dashboard} className="flex min-h-0 flex-1 flex-col">
            <RunHistory runs={runs} now={now} tabs={tabs} open={openRun} />
          </div>
        </>
      )}
      {task && route.taskId && history && (
        <div key={task.id} hidden={!!route.runId} className="flex min-h-0 flex-1 flex-col">
          <TaskHistory name={task.config.name} runs={taskRuns} now={now} back={back} open={openRun} />
        </div>
      )}
      {missing ? (
        <div className="text-muted-foreground m-auto grid gap-3 text-sm">
          {route.runId ? '运行记录已被删除或过期。' : '自动化已被删除。'}
          <Button size="sm" variant="outline" onClick={() => go()}>
            返回列表
          </Button>
        </div>
      ) : run ? (
        <RunDetail
          key={run.id}
          run={run}
          back={back}
          backLabel={history ? '执行' : dashboard ? '运行' : task?.config.name || '自动化'}
          siblings={taskRuns}
          action={
            task &&
            (canCancel(run, task) ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => cancel(run)}>
                <Square />
                {stopLabel(run)}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="@max-[32.5rem]/run-header:size-8 @max-[32.5rem]/run-header:has-[>svg]:px-0"
                tooltip
                aria-label="重新运行"
                disabled={busyRun}
                aria-busy={busy || undefined}
                onClick={() => start(task, run.id)}
              >
                <RefreshCw className={cn('size-3.5', busy && 'motion-safe:animate-spin')} />
                <span className="@max-[32.5rem]/run-header:hidden">重新运行</span>
              </Button>
            ))
          }
          blocked={!!editor || !!deletion}
          now={now}
          version={version}
          onSettled={isRemote ? refresh : undefined}
          open={(id) => go(route.taskId, id)}
        />
      ) : task && !route.runId && !history ? (
        <TaskDetail
          back={back}
          task={task}
          runs={taskRuns}
          now={now}
          open={openRun}
          all={openHistory}
          unavailable={unavailable.has(task.id)}
        />
      ) : null}
      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => {
            context(null);
            lastFocus.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {editor && (
        <Editor
          draft={editor}
          close={() => edit(null)}
          saved={saved}
          catalog={catalog}
          loadingFallback={
            <span role="status" className="p-3 text-xs">
              正在加载编辑器…
            </span>
          }
        />
      )}
      {deletion && (
        <DeleteAutomationDialog
          name={deletion.config.name}
          busy={busy}
          cancel={() => remove(null)}
          confirm={(remember) => confirmDelete(deletion, remember)}
        />
      )}
    </main>
  );
}
