import { useConfirm } from './shared/confirm';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderPlus,
  GitBranch,
  GitPullRequest,
  Laptop,
  MessageSquare,
  NotebookPen,
  Plus,
  RefreshCw,
  Search,
  TerminalSquare,
  WifiOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { FileChange, Host, Model, RemoteTask, TurnImage, Workspace } from '../../mygo';
import { AGENT_ORDER } from '../data';
import { message, unsupported, type Call, type Client } from './connection/client';
import { Header, Notice, Sheet, State } from './shared/ui';
import { basename, useAction } from './shared/helpers';
import { Files } from './files/files';
import type { FileShelf } from './files/file-review';
import { Git } from './git/git';
import { Chat } from './chat/chat';
import { useSwipeBack } from './shared/swipe';
import { useForeground, useTaskFeed, type TaskFeed } from './tasks/task-feed';
import { TaskButton, TaskCenter, TaskNotification } from './tasks/task-center';
import { useDraftRecovery } from './chat/use-draft-recovery';
import { CopyButton } from './shared/patch';
// The terminal must remain available when an already open page goes offline.
import Terminal from './terminal/terminal';

const tabs = [
  ['chat', 'AI 对话', MessageSquare],
  ['files', '文件', FileCode2],
  ['git', 'Git', GitPullRequest],
  ['terminal', '终端', TerminalSquare],
] as const;
type Tab = (typeof tabs)[number][0];

// Discover the host's CLIs once per project and connection. Git and chat can
// both use the same result even if the user switches tabs during discovery.
function useCatalog(call: Call, path: string, active: boolean) {
  const request = useRef<{ call: Call; path: string; promise: Promise<{ models: Model[]; error: string }> } | undefined>(
    undefined,
  );
  const [loaded, setLoaded] = useState<{ call: Call; path: string; models: Model[]; error: string }>();
  const current = loaded?.call === call && loaded.path === path ? loaded : undefined;
  useEffect(() => {
    if (!active || !path || current) return;
    let cancelled = false;
    if (request.current?.call !== call || request.current.path !== path) {
      const promise = call('catalog').then(
        (result) => {
          const models = result.models.filter((m) => AGENT_ORDER.some((id) => id === m.agent));
          const error = models.length ? '' : '没有可用模型，请在电脑上安装并登录 AI 命令行工具。';
          return { models, error };
        },
        (e) => ({ models: [], error: message(e) }),
      );
      request.current = { call, path, promise };
    }
    void request.current.promise.then((result) => {
      if (!cancelled) setLoaded({ call, path, ...result });
    });
    return () => {
      cancelled = true;
    };
  }, [active, call, current, path]);
  return {
    models: current?.models,
    error: current?.error,
    reload: () => {
      request.current = undefined;
      setLoaded(undefined);
    },
  };
}

export type Draft = { text: string; images?: TurnImage[] };
export type PaneProps = {
  workspace: Workspace;
  call: Call;
  client: Client;
  catalog: ReturnType<typeof useCatalog>;
  host: Host;
  connected: boolean;
  visible: boolean;
  tasks: RemoteTask[];
  feed: TaskFeed;
  shelf: FileShelf;
  saveShelf: (next: FileShelf) => void;
  showTask: (id: string) => void;
  targetTask: string;
  openConversation: RefObject<((id: string) => void) | null>;
  reloadTasks: (afterWrite?: boolean) => Promise<void>;
  refresh: () => Promise<void>;
  refreshing: boolean;
  update: (next: Workspace) => void;
  backAction: RefObject<(() => boolean) | null>;
  afterDiscard: RefObject<((files: FileChange[]) => void) | null>;
  dirty: (value: boolean) => void;
  draft: (
    key: string,
  ) => readonly [string, (text: string, expected?: string) => void, Draft | undefined, (images: TurnImage[]) => void];
};
type Props = { client: Client; host: Host; online: boolean; back: () => void };
export function Workbench({ client, host, online, back }: Props) {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [refreshing, setRefreshing] = useState(false);
  const [center, setCenter] = useState<string>();
  const [targetTask, setTargetTask] = useState('');
  const openConversation = useRef<((id: string) => void) | null>(null);
  const [diagnose, setDiagnose] = useState(false);
  const foreground = useForeground();
  const afterDiscard = useRef<((files: FileChange[]) => void) | null>(null);
  const [open, setOpen] = useState(false);
  const filesBack = useRef<(() => boolean) | null>(null);
  const gitBack = useRef<(() => boolean) | null>(null);
  const [add, setAdd] = useState(false);
  const [path, setPath] = useState('');
  const [shelves, setShelves] = useState(new Map<string, FileShelf>());
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<Tab>('chat');
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set(['chat']));
  const [error, setError] = useState('');
  // Keep unsent text in this window only. Keyed panes can unmount on session
  // changes. Never restore a draft into a different session or project.
  const recovery = useDraftRecovery(host.device.id, workspace?.path ?? '', workspace?.branch ?? '');
  const { drafts, setDrafts } = recovery;
  const [showRecovery, setShowRecovery] = useState(false);
  const unsaved = Object.keys(drafts).length > 0;
  const draftPath = useRef('');
  const currentProject = useRef('');
  useLayoutEffect(() => {
    currentProject.current = workspace?.path ?? '';
    draftPath.current = unsaved ? currentProject.current : '';
  }, [unsaved, workspace?.path]);
  const draft: PaneProps['draft'] = (key) => [
    drafts[key]?.text ?? '',
    (text, expected) => {
      if (currentProject.current !== workspace?.path) return;
      setDrafts((previous) => {
        // Object identity distinguishes retyping the same text from the original draft.
        if (expected !== undefined && (previous[key] !== drafts[key] || (previous[key]?.text ?? '') !== expected))
          return previous;
        if ((previous[key]?.text ?? '') === text && (expected === undefined || !previous[key]?.images?.length)) return previous;
        const next = { ...previous };
        if (text || (expected === undefined && previous[key]?.images?.length)) next[key] = { ...previous[key], text };
        else delete next[key];
        return next;
      });
    },
    drafts[key],
    (images) => {
      if (currentProject.current !== workspace?.path) return;
      // Bound pending photos across conversations. Never evict unsent work.
      const used = Object.entries(drafts).reduce(
        (sum, [id, entry]) => (id === key ? sum : sum + (entry.images?.reduce((n, img) => n + img.data.length, 0) ?? 0)),
        0,
      );
      if (used + images.reduce((n, img) => n + img.data.length, 0) > 32 * 1024 * 1024)
        throw new Error('图片草稿占用过多，请先发送或移除其他对话的图片');
      setDrafts((previous) => {
        const next = { ...previous };
        const text = previous[key]?.text ?? '';
        if (images.length || text) next[key] = { text, images };
        else delete next[key];
        return next;
      });
    },
  ];
  const dirty = (changed: boolean) => draft('file')[1](changed ? 'changed' : '');
  const { busy, run, notice, error: actionError } = useAction();
  const id = host.device.id;
  const connected = online && host.connected;
  const call = useMemo(() => client.call(id, host.generation), [client, id, host.generation]);
  const catalog = useCatalog(call, workspace?.path ?? '', connected && open);
  const feed = useTaskFeed(client, host, call, connected && foreground);
  const { tasks, reloadTasks } = feed;
  const sequence = useRef(0);
  const connection = useRef<Call | null>(call);
  const inFlight = useRef<{ seq: number; promise: Promise<void> } | null>(null);
  useLayoutEffect(() => {
    sequence.current++;
    connection.current = connected ? call : null;
    inFlight.current = null;
    return () => {
      connection.current = null;
    };
  }, [call, connected]);
  const update = useCallback(
    (next: Workspace) => {
      if (connection.current !== call) return;
      sequence.current++;
      setRefreshing(false);
      if (draftPath.current && next.path !== draftPath.current) {
        setError('主机项目已切换。未保存的内容仍保留在当前页面，请先复制草稿或切回原项目。');
        return;
      }
      setWorkspace((old) => ({ ...next, recent: next.recent.length ? next.recent : (old?.recent ?? []) }));
      setError('');
    },
    [call],
  );
  // A newly selected workspace is immediately interactive. Fetching files,
  // refs and Git statistics must not hold the project picker or a chat open.
  const load = useCallback(
    (selection?: Workspace) => {
      if (inFlight.current?.seq === sequence.current) return inFlight.current.promise;
      const seq = ++sequence.current;
      setRefreshing(true);
      const promise = (async () => {
        try {
          const next = selection
            ? await call('workspaceDetails', selection.path, selection.branch, selection.detached).catch((e) => {
                if (!unsupported(e) || seq !== sequence.current) throw e;
                return call('workspace', '');
              })
            : await call('workspace', '');
          if (
            seq === sequence.current &&
            (!selection ||
              (next.path === selection.path && next.branch === selection.branch && next.detached === selection.detached))
          )
            update(next);
        } catch (e) {
          if (seq === sequence.current) setError(message(e));
        } finally {
          if (seq === sequence.current) setRefreshing(false);
          if (inFlight.current?.seq === seq) inFlight.current = null;
        }
      })();
      inFlight.current = { seq, promise };
      return promise;
    },
    [call, update],
  );
  const refresh = useCallback(() => (connection.current === call ? load() : Promise.resolve()), [call, load]);
  const selectWorkspace = useCallback(
    async (target: string) => {
      try {
        return { next: await call('selectWorkspace', target), light: true };
      } catch (e) {
        if (!unsupported(e)) throw e;
        return { next: await call('workspace', target), light: false };
      }
    },
    [call],
  );
  useEffect(() => {
    if (!connected) return;
    const seq = ++sequence.current;
    void selectWorkspace('').then(
      ({ next, light }) => {
        if (seq !== sequence.current) return;
        update(next);
        if (light && next.path && (!draftPath.current || draftPath.current === next.path)) void load(next);
      },
      (e) => {
        if (seq === sequence.current) {
          setError(message(e));
          setRefreshing(false);
        }
      },
    );
  }, [connected, selectWorkspace, update, load]);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  const confirmAction = useConfirm(call);
  const safeToLeave = async () =>
    !unsaved ||
    (await confirmAction('本项目有未保存的文件或尚未发送的内容。确定放弃并离开？', {
      title: '离开项目',
      confirmLabel: '放弃并离开',
      destructive: true,
    }));
  const select = (target: string, isNew = false, taskId?: string) =>
    void run(async () => {
      if (!(await safeToLeave())) return;
      if (!connected) throw new Error('主机离线，无法切换项目');
      const seq = ++sequence.current;
      setRefreshing(false);
      const { next, light } = isNew ? { next: await call('addProject', target), light: true } : await selectWorkspace(target);
      if (seq !== sequence.current || connection.current !== call) return;
      draftPath.current = '';
      setDrafts({});
      setFilter('');
      setPath('');
      setAdd(false);
      setVisited(new Set(['chat']));
      setTab('chat');
      setOpen(true);
      setCenter(undefined);
      setTargetTask(taskId ?? '');
      update(next);
      if (light && next.path) void load(next);
    });
  const chooseTab = (next: Tab) => {
    if (tab === next) return;
    setVisited((current) => new Set(current).add(next));
    setTab(next);
    if (!connected) return;
    if (next === 'git') void refresh();
    if (next === 'terminal' || (next === 'chat' && feed.legacy)) void reloadTasks().catch((e) => setError(message(e)));
  };
  const details = workspace && open && workspace.path;
  const draftButton = (
    <button className="icon" aria-label="草稿恢复" onClick={() => setShowRecovery(true)}>
      <NotebookPen size={20} />
    </button>
  );
  const projects = workspace?.recent.slice() ?? [];
  if (workspace?.path && !projects.some((p) => p.path === workspace.path))
    projects.unshift({ path: workspace.path, branch: workspace.branch, name: basename(workspace.path) });
  const needle = filter.trim().toLocaleLowerCase();
  const matching = needle
    ? projects.filter((p) => [p.name, p.path, p.branch].some((value) => value.toLocaleLowerCase().includes(needle)))
    : projects;
  const count = (kind: string) => tasks.filter((t) => t.workspace === workspace?.path && t.kind === kind && !t.done).length;
  const reconnect = () => void run(() => client.reconnect(id));
  const showTask = (key: string) => {
    feed.clearAlert();
    setCenter(key);
  };
  const taskButton = <TaskButton feed={feed} disabled={!workspace || busy} open={() => showTask('')} />;
  const shelf = shelves.get(workspace?.path ?? '') ?? { recent: [], favorites: [] };
  const saveShelf = (next: FileShelf) => {
    if (!workspace) return;
    setShelves((previous) => {
      const saved = new Map(previous);
      saved.delete(workspace.path);
      saved.set(workspace.path, next);
      if (saved.size > 24) saved.delete(saved.keys().next().value!);
      return saved;
    });
  };
  const swipe = useSwipeBack(() => {
    if (busy || center !== undefined) return;
    const custom = tab === 'files' ? filesBack.current : tab === 'git' ? gitBack.current : null;
    if (!custom?.()) setOpen(false);
  });
  const updatePane = (next: Workspace) => {
    if (workspace?.path === currentProject.current && next.path === currentProject.current) update(next);
  };
  const pane = workspace
    ? {
        backAction: filesBack,
        shelf,
        saveShelf,
        workspace,
        call,
        host,
        client,
        catalog,
        connected,
        tasks,
        feed,
        showTask,
        targetTask,
        openConversation,
        reloadTasks,
        refresh,
        refreshing,
        update: updatePane,
        afterDiscard,
        dirty,
        draft,
      }
    : null;
  const openProject = (task: RemoteTask) => {
    if (task.workspace !== workspace?.path) {
      select(task.workspace, false, task.id);
      return;
    }
    openConversation.current?.(task.id);
    chooseTab('chat');
    setOpen(true);
    setCenter(undefined);
  };
  return (
    <>
      {details ? (
        <header className="top project-bar border-b px-2">
          <button
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl p-1.5 text-left"
            aria-label="切换项目"
            onClick={() => {
              setFilter('');
              setOpen(false);
            }}
          >
            <span className="flex min-w-0 flex-col">
              <span className="flex items-center gap-1 text-base font-semibold">
                <span className="truncate">{basename(workspace.path)}</span>
                <ChevronDown size={16} />
              </span>
              <span className="host-detail text-sub mt-0.5 flex items-center gap-1.5 text-xs">
                <span className={`size-1.5 shrink-0 rounded-full ${connected ? 'bg-emerald-500' : 'bg-muted'}`} />
                <span className="host-name truncate">
                  {host.device.name} · {connected ? host.latency + ' ms' : '连接中'}
                </span>
                {workspace.branch && <span className="compact-branch hidden truncate">{workspace.branch}</span>}
              </span>
            </span>
          </button>
          {taskButton}
          {draftButton}
          {workspace.branch && (
            <span className="badge max-w-[37%]">
              <GitBranch size={14} />
              <span className="truncate">{workspace.branch}</span>
            </span>
          )}
          <button
            className="icon text-sub"
            disabled={busy || !connected}
            aria-label="刷新项目"
            onClick={() => void run(() => Promise.all([refresh(), reloadTasks()]))}
          >
            <RefreshCw size={18} className={busy ? 'animate-spin' : ''} />
          </button>
        </header>
      ) : (
        <Header
          title={host.device.name}
          back={async () => {
            if (await safeToLeave()) back();
          }}
        >
          {taskButton}
          {draftButton}
          {workspace?.path && (
            <button className="quiet" disabled={busy} onClick={() => setOpen(true)}>
              返回项目
            </button>
          )}
          <button className="icon" aria-label="添加项目" disabled={!connected || busy} onClick={() => setAdd(true)}>
            <Plus />
          </button>
        </Header>
      )}
      {!connected && (
        <div className="bg-panel text-sub flex items-center gap-2 px-4 py-1 text-xs" role="status">
          <WifiOff size={15} />
          <span className="flex-1">
            {online ? host.error || '正在连接主机…' : '网络已断开，将自动重连'}
            {workspace ? ' · 写入已暂停' : ''}
          </span>
          <button className="quiet" disabled={!online || busy} onClick={reconnect}>
            重连
          </button>
        </div>
      )}
      {center === undefined && <TaskNotification feed={feed} open={showTask} />}
      {connected && <Notice text={error} clear={() => setError('')} />}
      {!add && notice}
      <Notice text={recovery.error} />
      {!details && (
        <div className="scroll flex flex-col px-4">
          {!workspace ? (
            !connected ? (
              <State title="正在等待主机" icon={WifiOff}>
                请保持电脑唤醒并运行 Work，检查中继状态和设备授权。
              </State>
            ) : error ? (
              <button className="quiet" onClick={() => void refresh()}>
                重新读取项目
              </button>
            ) : (
              <State title="正在读取项目" />
            )
          ) : (
            <>
              <button
                className="hint mt-1 flex min-h-11 items-center gap-1.5"
                aria-label="连接诊断"
                onClick={() => setDiagnose(true)}
              >
                <Laptop size={16} />
                {connected ? '加密中继 · ' + host.latency + ' ms' : '等待重连'} · {projects.length} 个项目
                <ChevronRight size={14} />
              </button>
              {projects.length ? (
                <>
                  <h2 className="section">{needle ? '找到 ' + matching.length + ' 个工作区' : '选择工作区'}</h2>
                  {matching.length === 0 && <p className="hint py-5 text-center">没有符合条件的项目</p>}
                  <div className={matching.length ? 'grouped shrink-0' : 'hidden'}>
                    {matching.map((p) => {
                      const running = tasks.filter((t) => t.workspace === p.path && !t.done).length;
                      const desktop = feed.desktop?.[p.path];
                      return (
                        <button
                          className="row"
                          key={p.path}
                          disabled={busy || !connected}
                          onClick={() => {
                            if (p.path === workspace.path) {
                              setOpen(true);
                              return;
                            }
                            select(p.path);
                          }}
                        >
                          <Folder size={21} className="text-sub" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{p.name || basename(p.path)}</span>
                            <span className="text-sub mt-0.5 block truncate text-xs" dir="auto">
                              {p.path}
                            </span>
                            <span className="text-sub mt-1 flex flex-wrap items-center gap-1 text-xs">
                              {p.branch && (
                                <span className="inline-flex min-w-0 items-center gap-1">
                                  <GitBranch size={12} />
                                  <span className="truncate">{p.branch}</span>
                                </span>
                              )}
                              {running > 0 && <span className="text-good shrink-0"> · {running} 个任务运行中</span>}
                              {desktop && (
                                <span className="text-accent inline-flex shrink-0 items-center gap-1">
                                  <Laptop size={13} />
                                  {desktop.pending
                                    ? desktop.pending + ' 个电脑对话待确认'
                                    : desktop.running + ' 个电脑对话进行中'}
                                </span>
                              )}
                            </span>
                          </span>
                          <ChevronRight size={17} className="text-muted" />
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <State icon={FolderPlus} title="还没有项目">
                  输入电脑上的项目绝对路径，或先在电脑中打开文件夹。
                </State>
              )}
              <button className="quiet mt-3 mb-4 shrink-0 self-center" disabled={!connected || busy} onClick={() => setAdd(true)}>
                <FolderPlus size={16} />
                添加主机上的项目
              </button>
            </>
          )}
        </div>
      )}
      {!details && projects.length > 0 && (
        <div className="mobile-search bg-panel mx-4 mb-2 flex shrink-0 items-center gap-2 rounded-2xl px-3">
          <Search size={18} className="text-muted" />
          <input
            type="search"
            className="min-h-11 flex-1 appearance-none bg-transparent text-base [&::-webkit-search-cancel-button]:hidden"
            placeholder="搜索项目、路径或分支"
            aria-label="筛选项目"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button className="icon text-sub -mr-3" aria-label="清空筛选" onClick={() => setFilter('')}>
              <X size={17} />
            </button>
          )}
        </div>
      )}
      {workspace?.path && pane && (
        <div {...swipe} className={details ? 'work-area flex min-h-0 flex-1 flex-col' : 'hidden'} key={workspace.path}>
          {tabs.map(([key]) => {
            if (!visited.has(key)) return null;
            const Page = { chat: Chat, files: Files, git: Git, terminal: Terminal }[key];
            return (
              <section key={key} className={tab === key ? 'flex min-h-0 flex-1 flex-col overflow-y-auto' : 'hidden'}>
                <Page
                  {...pane}
                  backAction={key === 'git' ? gitBack : filesBack}
                  visible={foreground && !!details && tab === key && center === undefined}
                />
              </section>
            );
          })}
          <nav
            className="workspace-tabs grid shrink-0 grid-cols-4 border-t pt-1"
            style={{ '--tab-index': tabs.findIndex(([key]) => key === tab) } as CSSProperties}
            aria-label="远程工作区"
          >
            {tabs.map(([key, label, Icon]) => {
              const badge =
                key === 'chat' || key === 'terminal'
                  ? count(key) + (key === 'chat' ? (feed.desktop?.[workspace.path]?.running ?? 0) : 0)
                  : key === 'git'
                    ? workspace.changes.length
                    : drafts['file']
                      ? '•'
                      : '';
              return (
                <button
                  key={key}
                  aria-label={label}
                  aria-current={tab === key ? 'page' : undefined}
                  onClick={() => chooseTab(key)}
                  className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 px-1 text-[0.6875rem] leading-tight ${tab === key ? 'text-accent font-semibold' : 'text-muted'}`}
                >
                  <span className="relative">
                    <Icon size={22} strokeWidth={tab === key ? 2.35 : 1.8} />
                    {!!badge && (
                      <span className="bg-accent text-surface absolute -top-1 -right-3 min-w-3.5 rounded-full px-0.5 text-[0.6875rem]">
                        {badge}
                      </span>
                    )}
                  </span>
                  {label}
                </button>
              );
            })}
          </nav>
        </div>
      )}
      {center !== undefined && pane && (
        <TaskCenter
          pane={{ ...pane, visible: foreground }}
          selected={center}
          choose={setCenter}
          close={() => setCenter(undefined)}
          openProject={openProject}
          busy={busy}
          error={actionError || error}
        />
      )}
      {showRecovery && (
        <Sheet title="草稿恢复" close={() => setShowRecovery(false)}>
          <label className="row gap-3">
            <input
              type="checkbox"
              className="size-5 accent-current"
              checked={recovery.enabled}
              onChange={(event) => recovery.toggle(event.target.checked)}
              aria-label="保存文本草稿以便恢复"
            />
            <span>保存文本草稿以便恢复</span>
          </label>
          <p className="hint mt-2">
            开启后，聊天文本、提交说明和终端输入将保存在当前浏览器，保留 7
            天。请仅在自己的设备上开启；关闭后清除这台主机的恢复副本。
          </p>
          <p className="hint mt-2">
            重新进入原项目、分支和会话时自动恢复，不会自动发送或执行。图片和文件编辑不保存。找不到原会话时，可以在这里复制文本。
          </p>
          <Notice text={recovery.error} />
          <h3 className="section">当前项目的文本草稿</h3>
          <div className="max-h-[45dvh] space-y-3 overflow-y-auto">
            {Object.entries(drafts)
              .filter(([key, draft]) => key !== 'file' && draft.text)
              .map(([key, draft], index) => (
                <div className="bg-panel rounded-xl p-3" key={key}>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>
                      {key === 'git' ? '提交说明' : key.startsWith('terminal:') ? '终端输入' : '聊天草稿'} · {index + 1}
                    </span>
                    <CopyButton text={draft.text} label="复制草稿" />
                  </div>
                  <textarea
                    className="field mt-2 font-mono text-sm"
                    rows={3}
                    readOnly
                    value={draft.text}
                    aria-label={'草稿文本 ' + (index + 1)}
                  />
                </div>
              ))}
            {!Object.entries(drafts).some(([key, draft]) => key !== 'file' && draft.text) && <p className="hint">暂无文本草稿</p>}
          </div>
        </Sheet>
      )}
      {diagnose && (
        <Sheet title="连接诊断" close={() => setDiagnose(false)}>
          <p className="font-medium">
            {host.device.name} ·{' '}
            {connected
              ? host.latency < 150
                ? '连接良好'
                : host.latency < 400
                  ? '有延迟'
                  : '延迟较高'
              : online
                ? '正在重连…'
                : '手机离线'}
          </p>
          <p className="hint mt-2">
            {connected
              ? '加密中继往返时间 ' + host.latency + ' ms'
              : host.error || '请确认手机已联网，电脑保持唤醒并已开启公网中继。'}
          </p>
          <p className="hint mt-2">
            {feed.legacy
              ? '主机使用兼容模式，升级电脑端可获取实时任务状态。'
              : '网络恢复后将自动接回任务与终端。写入结果不明时请先核对主机。'}
          </p>
          <button className="quiet" disabled={!online || busy} onClick={reconnect}>
            <RefreshCw size={16} />
            重新连接
          </button>
        </Sheet>
      )}
      {add && (
        <Sheet
          title="添加现有项目"
          close={() => {
            if (!busy) setAdd(false);
          }}
        >
          <p className="hint mb-3">输入这台电脑上现有的文件夹绝对路径。</p>
          <input
            className="field"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={host.device.os === 'windows' ? 'D:\\项目\\Work' : '/Users/name/Projects/Work'}
            value={path}
            onChange={(e) => setPath(e.target.value)}
            aria-label="项目绝对路径"
          />
          {notice}
          <button className="action mt-4" disabled={busy || !connected || !path.trim()} onClick={() => select(path.trim(), true)}>
            添加并打开
          </button>
        </Sheet>
      )}
    </>
  );
}
