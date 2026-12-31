import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Copy,
  GitCompareArrows,
  Hash,
  History,
  LocateFixed,
  PanelBottomOpen,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { FileChange, GitCommitAction, GitHistoryRef, WorkspaceCommit } from '@/mygo';
import { cn } from '@/lib/class-names';
import { useShell, type FileTabState } from '@/chat/store';
import { commitView } from '@/chat/features/source-control/lib/git-review';
import { WorktreeCatalogContext } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { actionNames, canApplyToCommit, commitActions, type GraphAction } from '@/chat/features/git-graph/lib/git-graph';
import { graphLayout, graphPanels, noFilters, type SearchFields } from '@/chat/features/git-graph/lib/git-graph-tools';
import type { GraphAnalysis } from '@/chat/features/git-graph/lib/git-graph-analysis';
import { useGitGraphHistory, useGraphSearch } from '@/chat/features/git-graph/lib/use-git-graph-history';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { shortcutAction } from '@/chat/shared/lib/keyboard-bindings';
import { shortcutCovered } from '@/chat/shared/lib/workbench-shortcuts';
import type { BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { ContextMenu, copyTextToClipboard, type ContextMenuState, type ContextMenuItem } from '../../../shared/components/context-menu';
import { GraphTimeline } from './git-graph-timeline';
import { GitGraphFilter, GraphJump } from './git-graph-refs';
import { GraphFilters, GraphDisplay, GraphSettings, GraphSplitter, useGraphSize, type GraphLayout } from './git-graph-tools';
import { GraphDetails, ConfirmCommitAction, type PendingCommitAction } from './git-graph-details';
import { GraphCompare, comparison, type GraphComparison } from './git-graph-compare';
import { GraphAnalysisPreview } from './git-graph-analysis';
import { GraphManagement } from './git-graph-management';

const none: WorkspaceCommit[] = [];
const defaultLayout = graphLayout(null);
type Props = { tab: FileTabState; groupId: string };
type SearchState = { query: string; filters: SearchFields; index: number };
const resetSearch: SearchState = { query: '', filters: noFilters, index: 0 };
const saved = new WeakMap<FileTabState, { search: SearchState; range: GraphComparison | undefined }>();
export function GitGraphPane(props: Props) {
  const catalog = useContext(WorktreeCatalogContext);
  const here = catalog?.byPath.get(props.tab.projectPath);
  const owner = here?.id ?? props.tab.projectPath;
  const workspaces = useMemo(() => {
    const peers = new Map<string, BoardCard>();
    if (here)
      for (const card of catalog?.allCards ?? [])
        if (card.id !== here.id && !card.detached && card.branch && card.repository.path === here.repository.path)
          peers.set('refs/heads/' + card.branch, card);
    return peers;
  }, [catalog?.allCards, here]);
  if (!here && catalog?.loading && !catalog.data) return null;
  return (
    <GraphContent
      {...props}
      key={props.tab.id + owner}
      repository={here?.repository.path ?? props.tab.projectPath}
      owner={owner}
      workspaces={workspaces}
    />
  );
}
function GraphContent({
  tab,
  groupId,
  owner,
  repository,
  workspaces,
}: Props & { owner: string; repository: string; workspaces: Map<string, BoardCard> }) {
  const root = tab.projectPath;
  const { actions, shell } = useShell();
  const { workspace } = shell;
  const [layout, save] = useSidebarPreferences('work.git-graph.layout:' + owner, graphLayout);
  const resize = useCallback((next: Partial<GraphLayout>) => save((old) => ({ ...old, ...next })), [save]);
  const options = useMemo(
    () => ({ ...(layout.dateOrder && { dateOrder: true }), ...(layout.hideRemotes && { hideRemotes: true }) }),
    [layout.dateOrder, layout.hideRemotes],
  );
  const rowHeight = layout.compact ? 20 : 26;
  const history = useGitGraphHistory(
    tab,
    owner,
    JSON.stringify([workspace.branch, workspace.detached, workspace.branchVersion, ...workspaces.keys()]),
    layout.firstParent,
    options,
    rowHeight,
  );
  const { page, fetchPage, legacy } = history;
  const [search, setSearch] = useState<SearchState>(() => saved.get(tab)?.search ?? resetSearch);
  const { query, filters, index } = search;
  const offset = Math.floor(index / 50) * 50;
  const matches = useGraphSearch(root, history, query, filters, offset);
  const { searching } = matches;
  const [range, setRange] = useState<GraphComparison | undefined>(() => saved.get(tab)?.range);
  useLayoutEffect(() => {
    saved.set(tab, { search, range });
  }, [tab, search, range]);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [pending, setPending] = useState<PendingCommitAction>();
  const [analysis, analyze] = useState<GraphAnalysis>();
  const [manage, setManage] = useState<WorkspaceCommit | null>();
  const { container, width, height } = useGraphSize();
  const panels = graphPanels(width, layout);
  const previewLayout = panels.files
    ? {
        width: panels.files,
        max: panels.filesMax,
        initial: width * defaultLayout.fileRatio,
        resize: (size: number) => resize({ fileRatio: size / width }),
      }
    : undefined;
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const max = Math.max(0, height - 95);
  const min = Math.min(max, 185);
  const size = Math.max(min, Math.min(max, Math.round(height * layout.ratio)));
  const items = searching ? matches.items : (page?.items ?? none);
  const current = searching ? items[index - offset] : (items.find((item) => item.hash === history.selected) ?? items[0]);
  const disabled = shell.workspaceBusy || shell.workspaceLocked || shell.workspaceDetailsBusy || shell.gitBusy;
  const activeFetch = useRef<typeof fetchPage | null>(null);
  useLayoutEffect(() => {
    activeFetch.current = fetchPage;
    return () => {
      activeFetch.current = null;
    };
  }, [fetchPage]);
  if (
    pending &&
    (!page ||
      pending.head !== page.head ||
      pending.branch !== workspace.branch ||
      pending.detached !== workspace.detached ||
      pending.hash !== current?.hash)
  )
    setPending(undefined);
  if (searching && !matches.loading && index > 0 && index >= matches.total) setSearch({ ...search, index: 0 });
  useEffect(() => {
    function find(event: KeyboardEvent) {
      if (
        shell.activeGroupId !== groupId ||
        event.defaultPrevented ||
        event.isComposing ||
        shortcutAction(event) !== 'find' ||
        shortcutCovered() ||
        !panel.current?.getClientRects().length
      )
        return;
      if (
        event.target instanceof Element &&
        event.target !== input.current &&
        event.target.closest('input,textarea,[contenteditable=true],.monaco-editor,[data-workbench-shortcut-scope="terminal"]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      input.current?.focus();
      input.current?.select();
    }
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, [groupId, shell.activeGroupId]);
  const view = (item: WorkspaceCommit, files?: FileChange[]) =>
    actions.openGitView(commitView(item, files), 'permanent', groupId);
  const expand = () => {
    if (layout.collapsed) resize({ collapsed: false });
  };
  function clear() {
    setSearch(resetSearch);
    setPending(undefined);
  }
  function locate(hash: string) {
    clear();
    setRange(undefined);
    history.reveal(hash);
  }
  function compare(left: string, right?: string) {
    if (!page || legacy) return;
    expand();
    setPending(undefined);
    setRange(right ? comparison(left, right) : comparison(left, page.head || left));
  }
  function select(item: WorkspaceCommit, event: MouseEvent) {
    if ((event.metaKey || event.ctrlKey) && !legacy && current) {
      compare(range?.left.hash ?? current.hash, item.hash);
      return;
    }
    if (range) {
      setRange({ ...range, right: { hash: item.hash } });
      return;
    }
    setPending(undefined);
    if (searching) setSearch({ ...search, index: offset + items.indexOf(item) });
    else history.choose(item.hash);
    panel.current?.querySelector<HTMLElement>('[role=listbox]')?.focus({ preventScroll: true });
  }
  function move(delta: number) {
    if (searching) {
      if (matches.total) setSearch({ ...search, index: (index + delta + matches.total) % matches.total });
      return;
    }
    if (!current) return;
    const target = items[items.indexOf(current) + delta];
    if (target) history.reveal(target.hash);
    else if (delta < 0 && page?.start) void fetchPage('previous');
    else if (delta > 0 && page?.more) void fetchPage('more');
  }
  function request(item: WorkspaceCommit, action: GraphAction, ref?: GitHistoryRef) {
    if (!page || disabled || !canApplyToCommit(action, item)) return;
    expand();
    setRange(undefined);
    if (searching) setSearch({ ...search, index: offset + items.indexOf(item) });
    else history.choose(item.hash);
    setPending({
      action,
      hash: item.hash,
      subject: item.subject,
      head: page.head,
      branch: workspace.branch,
      detached: workspace.detached,
      name: ref?.id ?? '',
    });
  }
  async function confirm(req: GitCommitAction) {
    setPending(undefined);
    const success = await actions.applyCommitAction(req);
    if (activeFetch.current === fetchPage) void fetchPage('refresh', success && req.action !== 'create-branch' ? 'HEAD' : '');
  }
  function context(event: MouseEvent, item: WorkspaceCommit) {
    event.preventDefault();
    event.stopPropagation();
    const position = event.currentTarget.getBoundingClientRect();
    const from = range?.left.hash ?? current?.hash;
    const list: ContextMenuItem[] = [
      { id: 'open', label: '打开差异', onSelect: () => view(item) },
      { id: 'locate', icon: <LocateFixed />, label: '在图谱中定位', onSelect: () => locate(item.hash) },
    ];
    if (!legacy)
      list.push(
        { id: 'start', icon: <GitCompareArrows />, label: '设为比较起点', onSelect: () => compare(item.hash) },
        {
          id: 'compare',
          label: '与此提交比较',
          disabled: !from || from === item.hash,
          onSelect: () => {
            if (from) compare(from, item.hash);
          },
        },
        ...item.parents.map((parent, i) => ({
          id: 'parent-' + parent,
          label: '与父提交 ' + (i + 1) + ' 比较',
          onSelect: () => compare(parent, item.hash),
        })),
      );
    list.push(
      { kind: 'separator', id: 'operations' },
      ...commitActions.map((action) => ({
        id: action,
        label: actionNames[action],
        disabled: disabled || !canApplyToCommit(action, item),
        onSelect: () => request(item, action),
      })),
    );
    if (!legacy) list.push({ id: 'advanced', label: '高级 Git 管理', icon: <History />, onSelect: () => setManage(item) });
    list.push(
      { kind: 'separator', id: 'copy' },
      { id: 'copy-hash', icon: <Hash />, label: '复制提交哈希', onSelect: () => copyTextToClipboard(item.hash) },
      { id: 'copy-message', icon: <Copy />, label: '复制提交信息', onSelect: () => copyTextToClipboard(item.message) },
      { kind: 'separator', id: 'ai' },
      {
        id: 'explain',
        icon: <Sparkles />,
        label: '解释更改',
        onSelect: () => analyze({ kind: 'explain', hash: item.hash, subject: item.subject }),
      },
      {
        id: 'review',
        icon: <Sparkles />,
        label: '审阅提交',
        onSelect: () => analyze({ kind: 'review', hash: item.hash, subject: item.subject }),
      },
    );
    setMenu({
      x: event.clientX || position.left,
      y: event.clientY || position.bottom,
      width: 216,
      label: '提交操作',
      items: list,
    });
  }
  const error = matches.error || history.error;
  return (
    <div
      ref={panel}
      className="work-panel @container/graph h-full"
      data-git-view="graph"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || shortcutCovered())
          return;
        const target = event.target as Element;
        const editing = target === input.current;
        if (!editing && target.closest('input,textarea,button,[role=separator],[contenteditable=true],[data-graph-preview]'))
          return;
        if (event.key === 'Escape' && (searching || range || editing)) {
          event.preventDefault();
          event.stopPropagation();
          if (range) setRange(undefined);
          else {
            clear();
            input.current?.blur();
          }
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          event.stopPropagation();
          move(event.key === 'ArrowDown' ? 1 : -1);
        }
        if (event.key === 'Enter' && current) {
          event.preventDefault();
          event.stopPropagation();
          view(current);
        }
      }}
    >
      <div className="work-pane-tools bg-muted/60 flex-wrap gap-0.5 border-b border-(--work-divider) py-0.5">
        <GitGraphFilter
          head={page?.head ?? ''}
          current={page?.currentRef ?? ''}
          batch={(page?.graphVersion ?? 0) >= 2}
          remoteDelete={(page?.graphVersion ?? 0) >= 3}
          allowForce={(page?.graphVersion ?? 0) >= 4}
          workspaces={workspaces}
          disabled={disabled || !page?.head || workspace.path !== root}
          refresh={() => void fetchPage()}
          path={root}
          filter={history.filter}
          legacy={legacy}
          locate={locate}
          change={(value) => {
            if (JSON.stringify(value) !== JSON.stringify(history.filter)) {
              clear();
              setRange(undefined);
              history.change(value);
            }
          }}
        />
        <div className="hidden @min-[690px]/graph:flex">
          <GraphDisplay layout={layout} resize={resize} extended={(page?.graphVersion ?? 0) >= 5} />
        </div>
        <label className="relative ml-auto max-w-64 min-w-20 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
          <Input
            ref={input}
            density="compact"
            type="search"
            aria-label="搜索提交、作者、哈希"
            placeholder="搜索提交、作者、哈希…"
            className="pr-7 pl-7"
            value={query}
            onChange={(event) => setSearch({ ...search, query: event.target.value, index: 0 })}
          />
          {searching && (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              className="absolute top-1/2 right-0.5 -translate-y-1/2"
              tooltip
              aria-label="清空搜索"
              onClick={clear}
            >
              <X />
            </Button>
          )}
        </label>
        <GraphFilters values={filters} change={(values) => setSearch({ ...search, filters: values, index: 0 })} legacy={legacy} />
        <Button
          size="icon-toolbar"
          variant="ghost-muted"
          tooltip
          aria-label="返回上次查看的提交"
          disabled={!history.canGoBack}
          onClick={() => {
            clear();
            setRange(undefined);
            history.back();
          }}
        >
          <ArrowLeft />
        </Button>
        <Button
          size="icon-toolbar"
          variant="ghost-muted"
          tooltip
          aria-label="定位 HEAD"
          disabled={!page?.head}
          onClick={() => {
            if (page?.head) locate(page.head);
          }}
        >
          <LocateFixed />
        </Button>
        {!legacy && (
          <Button
            size="icon-toolbar"
            variant={range ? 'secondary' : 'ghost-muted'}
            tooltip
            aria-label="比较版本"
            disabled={!current}
            onClick={() => {
              if (current) compare(current.hash);
            }}
          >
            <GitCompareArrows />
          </Button>
        )}
        <Button size="icon-toolbar" variant="ghost-muted" tooltip aria-label="刷新提交" onClick={() => void fetchPage()}>
          <RefreshCw className={cn(history.loading && 'animate-spin')} />
        </Button>
        {layout.collapsed && (
          <Button size="icon-toolbar" variant="ghost-muted" tooltip aria-label="展开提交详情" onClick={expand}>
            <PanelBottomOpen />
          </Button>
        )}
        <div className="hidden @min-[760px]/graph:block">
          <GraphJump path={root} head={page?.head ?? ''} locate={locate} hideRemotes={layout.hideRemotes} />
        </div>
        <GraphSettings
          narrow={width < 690}
          extended={(page?.graphVersion ?? 0) >= 5}
          layout={layout}
          save={save}
          legacy={legacy}
          manage={() => setManage(current ?? null)}
        />
      </div>
      {searching && (
        <div className="text-muted-foreground flex min-h-7 shrink-0 flex-wrap items-center gap-1 border-b px-2 text-[11px]">
          <span role="status" className="mr-auto tabular-nums">
            {legacy ? '旧主机 · 仅已加载提交 · ' : ''}
            {matches.loading ? '正在搜索…' : (matches.total ? index + 1 : 0) + ' / ' + matches.total + ' 个匹配'}
          </span>
          {current && (
            <Button size="xs" variant="ghost-muted" onClick={() => locate(current.hash)}>
              在图谱中定位
            </Button>
          )}
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="上一个匹配"
            tooltip
            disabled={!matches.total}
            onClick={() => move(-1)}
          >
            <ArrowUp />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="下一个匹配"
            tooltip
            disabled={!matches.total}
            onClick={() => move(1)}
          >
            <ArrowDown />
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive shrink-0 px-3 py-1 text-xs wrap-anywhere">
          {error}
        </p>
      )}
      <div ref={container} data-graph-layout="bottom" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <GraphTimeline
          rowHeight={rowHeight}
          root={root}
          repository={repository}
          history={history}
          layout={layout}
          resize={resize}
          items={items}
          selected={current?.hash ?? ''}
          searching={searching}
          searchIndex={index - offset}
          searchLoading={matches.loading}
          disabled={disabled}
          workspaces={workspaces}
          menu={setMenu}
          context={context}
          checkout={(item, ref) => request(item, 'checkout-branch', ref)}
          select={select}
          view={view}
        />
        {!layout.collapsed && (current || range) && (
          <>
            <GraphSplitter
              vertical={false}
              reverse
              label="调整提交详情大小"
              value={size}
              min={min}
              max={max}
              initial={height * defaultLayout.ratio}
              resize={(n) => resize({ ratio: n / Math.max(1, height) })}
            />
            <aside
              aria-label="提交详情"
              className="scrollbar-sleek flex min-h-0 min-w-0 shrink-0 flex-col overflow-auto"
              style={{ height: size }}
            >
              {pending ? (
                <ConfirmCommitAction
                  key={pending.hash + pending.action + pending.name}
                  pending={pending}
                  disabled={disabled}
                  confirm={(req) => void confirm(req)}
                  cancel={() => setPending(undefined)}
                />
              ) : range ? (
                <GraphCompare
                  root={root}
                  groupId={groupId}
                  range={range}
                  head={page?.head ?? ''}
                  items={items}
                  change={setRange}
                  close={() => setRange(undefined)}
                  analyze={analyze}
                  previewLayout={previewLayout}
                />
              ) : (
                current && (
                  <GraphDetails
                    key={current.hash}
                    item={current}
                    head={page?.head ?? ''}
                    path={root}
                    groupId={groupId}
                    view={(files) => view(current, files)}
                    more={(event) => context(event, current)}
                    reveal={locate}
                    compare={compare}
                    close={() => resize({ collapsed: true })}
                    previewLayout={previewLayout}
                    legacy={legacy}
                    request={history.request}
                  />
                )
              )}
            </aside>
          </>
        )}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {analysis && <GraphAnalysisPreview root={root} groupId={groupId} analysis={analysis} close={() => analyze(undefined)} />}
      {manage !== undefined && page && (
        <GraphManagement
          root={root}
          repository={repository}
          groupId={groupId}
          item={manage}
          head={page.head}
          items={items}
          disabled={disabled}
          close={() => setManage(undefined)}
          refresh={() => void fetchPage()}
        />
      )}
    </div>
  );
}
