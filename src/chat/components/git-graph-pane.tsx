import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { commitView } from '@/chat/lib/git-review';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Copy, Hash, RefreshCw, Sparkles } from 'lucide-react';
import type { FileChange, GitCommitAction, GitHistoryRef, WorkspaceCommit } from '@/mygo';
import { cn } from '@/lib/class-names';
import { useShell, type FileTabState } from '@/chat/store';
import { WorktreeCatalogContext } from '@/chat/lib/use-worktree-catalog';
import {
  actionNames,
  commitTime,
  canApplyToCommit,
  commitActions,
  graphLanes,
  graphColumnWidth,
  type GraphAction,
} from '@/chat/lib/git-graph';
import { useGitGraphHistory } from '@/chat/lib/use-git-graph-history';
import { GIT_GRAPH_HEADER_HEIGHT, useGitGraphViewport } from '@/chat/lib/use-git-graph-viewport';
import type { BoardCard } from '@/chat/lib/workspace-board';
import { Button } from '@/chat/ui/button';
import { ContextMenu, copyTextToClipboard, type ContextMenuState } from './context-menu';
import { GraphLines } from './git-graph-lines';
import { GraphRefs, GitGraphFilter } from './git-graph-refs';
import { GraphDetails, ConfirmCommitAction, type PendingCommitAction } from './git-graph-details';

const none: WorkspaceCommit[] = [];
type Props = { tab: FileTabState; groupId: string };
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
  return <GraphContent {...props} key={props.tab.id + owner} owner={owner} workspaces={workspaces} />;
}
function GraphContent({ tab, groupId, owner, workspaces }: Props & { owner: string; workspaces: Map<string, BoardCard> }) {
  const { actions, shell } = useShell();
  const { workspace } = shell;
  const history = useGitGraphHistory(
    tab,
    owner,
    JSON.stringify([workspace.branch, workspace.detached, workspace.branchVersion, ...workspaces.keys()]),
  );
  const { page, loading, error, fetchPage, readTop, writeTop, initialWidth, saveWidth, choose, revealId } = history;
  const [width, setWidth] = useState(initialWidth);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [pending, setPending] = useState<PendingCommitAction>();
  const details = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const items = page?.items ?? none;
  const lanes = useMemo(() => graphLanes(items, page?.currentRef, page?.upstream), [items, page?.currentRef, page?.upstream]);
  const maxWidth = useMemo(() => lanes.reduce((max, row) => Math.max(max, (row.columns + 1) * 11), 132), [lanes]);
  const graphWidth = graphColumnWidth(width, maxWidth);
  const columns = '160px ' + graphWidth + 'px minmax(200px,1fr) 120px 100px';
  const {
    scroll,
    items: virtualRows,
    height,
    onScroll,
    lastVisible,
    reveal: scrollTo,
  } = useGitGraphViewport(items.length, readTop, writeTop);
  const current = useMemo(() => items.find((row) => row.hash === history.selected) ?? items[0], [items, history.selected]);
  const disabled = shell.workspaceBusy || shell.workspaceLocked || shell.workspaceDetailsBusy || shell.gitBusy;
  // A checkout may finish after a filter change or the graph tab has closed.
  // Its callback must never start another read under the obsolete filter.
  const activeFetch = useRef<typeof fetchPage | null>(null);
  useLayoutEffect(() => {
    activeFetch.current = fetchPage;
    return () => {
      activeFetch.current = null;
    };
  }, [fetchPage]);
  if (pending && !loading && page && current?.hash !== pending.hash) setPending(undefined);
  useLayoutEffect(() => {
    if (details.current) details.current.scrollTop = 0;
  }, [current?.hash, pending]);
  useEffect(() => {
    if (!loading && !error && page?.more && lastVisible >= 0 && lastVisible >= items.length - 9) void fetchPage(true);
  }, [fetchPage, loading, error, page, lastVisible, items.length]);
  useLayoutEffect(() => {
    if (!revealId || loading || error) return;
    const index = items.findIndex((row) => row.hash === revealId);
    if (index >= 0) {
      scrollTo(index);
      choose(revealId);
    } else if (page?.more) void fetchPage(true);
    else choose(current?.hash ?? '');
  }, [revealId, items, scrollTo, choose, fetchPage, current?.hash, loading, error, page?.more]);
  function resize(next: number) {
    const value = graphColumnWidth(next, maxWidth);
    saveWidth(value);
    setWidth(value);
  }
  function select(hash: string) {
    setPending(undefined);
    choose(hash);
  }
  const view = (item: WorkspaceCommit, files?: FileChange[]) =>
    actions.openGitView(commitView(item, files), 'permanent', groupId);
  function request(item: WorkspaceCommit, action: GraphAction, ref?: GitHistoryRef) {
    if (!page || disabled || !canApplyToCommit(action, item)) return;
    choose(item.hash);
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
    if (activeFetch.current === fetchPage) void fetchPage(false, success && req.action !== 'create-branch');
  }
  function context(event: MouseEvent, item: WorkspaceCommit) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      width: 224,
      label: '提交操作',
      items: [
        ...commitActions.map((action) => ({
          id: action,
          label: actionNames[action],
          disabled: disabled || !canApplyToCommit(action, item),
          onSelect: () => request(item, action),
        })),
        { kind: 'separator', id: 'before-copy' },
        { id: 'copy-hash', icon: <Hash />, label: '复制提交哈希', onSelect: () => copyTextToClipboard(item.hash) },
        { id: 'copy-message', icon: <Copy />, label: '复制提交信息', onSelect: () => copyTextToClipboard(item.message) },
        { kind: 'separator', id: 'before-explain' },
        { id: 'explain', icon: <Sparkles />, label: '解释更改', onSelect: () => actions.explainCommit(item, groupId) },
      ],
    });
  }
  return (
    <div className="work-panel h-full" data-git-view="graph">
      <div className="work-pane-tools h-10 justify-between gap-2 border-b border-(--work-divider)">
        <GitGraphFilter
          path={tab.projectPath}
          filter={history.filter}
          change={(value) => {
            if (JSON.stringify(value) !== JSON.stringify(history.filter)) setPending(undefined);
            history.change(value);
          }}
        />
        <Button size="icon-toolbar" variant="ghost-muted" aria-label="刷新提交" onClick={() => void fetchPage(false)}>
          <RefreshCw className="size-4" />
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive shrink-0 px-3 py-2 text-xs wrap-anywhere">
          {error}
        </p>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-x-auto">
        <div
          ref={scroll}
          onScroll={onScroll}
          className="scrollbar-sleek min-w-0 flex-1 overflow-auto"
          style={{ scrollPaddingTop: GIT_GRAPH_HEADER_HEIGHT }}
        >
          <div
            className="bg-background text-muted-foreground sticky top-0 z-10 grid items-center border-b px-3 text-[11px]"
            style={{ height: GIT_GRAPH_HEADER_HEIGHT, gridTemplateColumns: columns, minWidth: graphWidth + 604 }}
          >
            <span>分支 / 标签</span>
            <div className="relative flex h-full items-center">
              图
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label="调整图形列宽"
                aria-valuemin={44}
                aria-valuemax={maxWidth}
                aria-valuenow={graphWidth}
                className="hover:bg-accent focus-visible:ring-ring absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none focus-visible:ring-1 focus-visible:outline-none"
                onDoubleClick={() => resize(132)}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { x: e.clientX, width: graphWidth };
                }}
                onPointerMove={(e) => {
                  if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
                    resize(drag.current.width + e.clientX - drag.current.x);
                }}
                onLostPointerCapture={() => {
                  drag.current = null;
                }}
                onKeyDown={(e) => {
                  if (['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
                    e.preventDefault();
                    e.stopPropagation();
                    resize(e.key === 'Home' ? 132 : e.key === 'End' ? maxWidth : graphWidth + (e.key === 'ArrowLeft' ? -11 : 11));
                  }
                }}
              />
            </div>
            <span>消息</span>
            <span>作者</span>
            <span>日期</span>
          </div>
          <div
            role="listbox"
            aria-label="提交历史"
            aria-busy={loading}
            className="relative"
            style={{ height: height, minWidth: graphWidth + 604 }}
          >
            {virtualRows.map(({ index, start }) => {
              const item = items[index]!;
              const hasBody = item.message.trim() !== item.subject;
              return (
                <div
                  key={item.hash}
                  role="option"
                  aria-selected={current === item}
                  data-current={current === item}
                  className={cn(
                    'hover:bg-accent absolute top-0 left-0 grid h-6 w-full items-center px-3 text-xs',
                    current === item && 'bg-accent',
                  )}
                  style={{ transform: 'translateY(' + start + 'px)', gridTemplateColumns: columns }}
                  onClick={() => select(item.hash)}
                  onContextMenu={(e) => context(e, item)}
                >
                  <GraphRefs
                    refs={item.refs}
                    current={page?.currentRef ?? ''}
                    workspaces={workspaces}
                    openTree={(tree) => void actions.openWorktree(tree.repository.path, tree.id, tree.branch)}
                    disabled={disabled}
                    checkout={(ref) => request(item, 'checkout-branch', ref)}
                    showMenu={setMenu}
                  />
                  <div className="min-w-0 overflow-hidden">
                    <GraphLines item={item} lane={lanes[index]!} head={page?.head === item.hash} visibleWidth={graphWidth} />
                  </div>
                  <Button
                    variant="plain"
                    className="min-w-0 truncate pr-3 text-left"
                    title={hasBody ? item.message : undefined}
                    ref={titleOnOverflow(hasBody ? undefined : item.subject)}
                    onDoubleClick={() => view(item)}
                  >
                    {item.subject}
                  </Button>
                  <span className="text-muted-foreground truncate pr-2">{item.author}</span>
                  <span className="text-muted-foreground truncate text-[11px]">{commitTime(item)}</span>
                </div>
              );
            })}
          </div>
          {page?.more && (
            <Button className="m-2" variant="ghost" size="sm" disabled={loading} onClick={() => void fetchPage(true)}>
              加载更多
            </Button>
          )}
          {page && !items.length && <div className="text-muted-foreground p-4 text-xs">暂无提交</div>}
        </div>
        <aside ref={details} className="scrollbar-sleek w-80 min-w-64 shrink-0 overflow-y-auto border-l">
          {pending && current?.hash === pending.hash && (
            <ConfirmCommitAction
              key={pending.hash + pending.action + pending.name}
              pending={pending}
              disabled={disabled}
              confirm={(req) => void confirm(req)}
              cancel={() => setPending(undefined)}
            />
          )}
          {current && (
            <GraphDetails
              key={current.hash}
              item={current}
              path={tab.projectPath}
              groupId={groupId}
              view={(files) => view(current, files)}
              request={(action) => request(current, action)}
              disabled={disabled}
              reveal={(hash) => {
                setPending(undefined);
                history.reveal(hash);
              }}
            />
          )}
        </aside>
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
