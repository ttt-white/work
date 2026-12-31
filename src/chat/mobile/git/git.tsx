import { Check, ChevronLeft, ChevronRight, GitBranch, GitCommitHorizontal, LoaderCircle, Minus, Plus, Undo2 } from 'lucide-react';
import { useEffect, useId, useState, useImperativeHandle, useRef } from 'react';
import type { FileChange, GitChangeAction, Workspace, WorkspaceDiff } from '../../../mygo';
import { stageEntries } from '../../features/source-control/lib/git-stage';
import { CommitSheet, type CommitAssistant, type CommitSelection } from './commit';
import type { PaneProps } from '../workbench';
import { Sheet, State } from '../shared/ui';
import { Patch } from '../shared/patch';
import { HistoryReview, StageSelection } from './git-review';
import { basename, goesToTrash, useAction } from '../shared/helpers';

function Stats({ change }: { change: Pick<FileChange, 'added' | 'removed'> }) {
  return (
    <span className="flex shrink-0 gap-1.5 font-mono text-xs">
      <span className="text-good">+{change.added}</span>
      <span className="text-bad">−{change.removed}</span>
    </span>
  );
}
type DiscardReview = {
  action: GitChangeAction;
  snapshot: Workspace;
  generation: number;
  interrupted?: boolean;
  version?: string;
};
const conflict = (file: FileChange) => file.status === 'conflicted' || !!file.conflict;
const unstagedFiles = (workspace: Workspace) => workspace.changes.filter((c) => !c.staged && !conflict(c));

export function Git(props: PaneProps) {
  const { workspace, host, call, connected, update, refresh, afterDiscard } = props;
  const groupId = useId();
  const [collapsed, setCollapsed] = useState({ conflict: false, staged: false, unstaged: false });
  const [review, setReview] = useState<'select' | 'history'>();
  const [diff, setDiff] = useState<WorkspaceDiff>();
  const [discard, setDiscard] = useState<DiscardReview>();
  const [compose, setCompose] = useState<CommitSelection>();
  const [assistant, setAssistant] = useState<CommitAssistant>({});
  const { run, busy, notice, setError } = useAction();
  const staged = workspace.changes.filter((c) => c.staged && !conflict(c));
  const unstaged = unstagedFiles(workspace);
  const conflicts = workspace.changes.filter(conflict);
  const trash = discard?.action.entries.filter(goesToTrash) ?? [];
  const stale =
    discard && (discard.interrupted || discard.generation !== host.generation || discard.snapshot.path !== workspace.path);
  // A short loss of connectivity can leave the very same transport alive.
  // Even then, never re-enable a confirmation opened before going offline.
  useEffect(() => {
    const interrupt = () => setDiscard((current) => current && { ...current, interrupted: true });
    window.addEventListener('offline', interrupt);
    return () => window.removeEventListener('offline', interrupt);
  }, []);
  // A previously visited Git pane still has the old list while the host
  // refreshes it. Do not dispatch a click against that stale render.
  const disabled = !connected || busy || props.refreshing;
  const details = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => details.current?.abort(), [call, connected]);
  const openDiff = (c: FileChange) =>
    void run(async () => {
      const controller = new AbortController();
      details.current = controller;
      try {
        const value = await props.client.call(host.device.id, host.generation, controller.signal)(
          'readWorkspaceDiff',
          workspace.path,
          c.path,
          c.staged,
        );
        if (!controller.signal.aborted) setDiff(value);
      } finally {
        if (details.current === controller) details.current = undefined;
      }
    });
  const stageGroup = (rows: FileChange[], stage: boolean) =>
    void run(async () => {
      if (!connected || !rows.length) return;
      // Only touch the paths in this group. A file created on the host since
      // the last refresh must never be silently included in the operation.
      try {
        const entries = stageEntries(rows, stage);
        update(await call('stageSelectedChanges', workspace.path, entries, stage));
      } catch (error) {
        void refresh();
        throw error;
      }
    });
  const reviewDiscard = () =>
    void run(async () => {
      if (!connected || !unstaged.length) return;
      const review: DiscardReview = {
        action: { operation: 'discard', entries: unstaged },
        snapshot: workspace,
        generation: host.generation,
      };
      setDiscard(review);
      try {
        const version = await call('reviewGitChanges', workspace.path, review.action);
        if (!version) throw new Error('无法核对主机文件，请刷新后重试');
        setDiscard((current) => (current?.action === review.action ? { ...current, version } : current));
      } catch (error) {
        setDiscard(undefined);
        void refresh();
        throw error;
      }
    });
  const confirmDiscard = () =>
    void run(async () => {
      if (!discard?.version || !connected || stale) return;
      const { snapshot, action, version } = discard;
      try {
        const latest = await call('workspace', '');
        const current = unstagedFiles(latest);
        if (
          latest.path !== snapshot.path ||
          latest.branch !== snapshot.branch ||
          latest.detached !== snapshot.detached ||
          latest.indexVersion !== snapshot.indexVersion ||
          current.length !== action.entries.length ||
          current.some(
            (row, i) =>
              row.path !== action.entries[i]?.path ||
              row.oldPath !== action.entries[i]?.oldPath ||
              row.status !== action.entries[i]?.status,
          )
        )
          throw new Error('分支或更改列表已变化，请重新核对后再丢弃');
        if (JSON.stringify(current) !== JSON.stringify(action.entries)) throw new Error('文件在确认期间已变更，请刷新后重新检查');
        // The host verifies file contents and index entries again under its
        // project lock. Never renew the review token or replay this write.
        update(await call('applyGitChanges', snapshot.path, action, version));
        afterDiscard.current?.(action.entries);
      } catch (error) {
        void refresh();
        throw error;
      } finally {
        setDiscard(undefined);
      }
    });
  const stage = (change: Pick<FileChange, 'path' | 'staged' | 'reviewVersion'>) =>
    void run(async () => {
      try {
        if (!change.reviewVersion) throw new Error('无法核对文件版本，请刷新或更新电脑端后重试');
        update(await call('stageChange', workspace.path, change.path, !change.staged, change.reviewVersion));
      } catch (error) {
        void refresh();
        throw error;
      } finally {
        setDiff(undefined);
      }
    });
  useImperativeHandle(props.backAction, () => () => {
    if (!diff) return false;
    if (!busy) {
      setDiff(undefined);
      setError('');
    }
    return true;
  });
  if (diff)
    return (
      <>
        <div className="flex items-center gap-1 border-b px-2">
          <button
            className="icon"
            aria-label="返回变更列表"
            onClick={() => {
              setDiff(undefined);
              setError('');
            }}
          >
            <ChevronLeft />
          </button>
          <span className="flex-1 truncate text-sm font-medium">{diff.path}</span>
          <Stats change={diff} />
        </div>
        {notice}
        <div className="scroll font-mono text-[0.8125rem] leading-5">
          {diff.patch ? (
            props.visible && <Patch key={diff.path} patch={diff.patch} />
          ) : (
            <State icon={GitBranch} title="没有文本差异" />
          )}
        </div>
        <div className="px-4 py-3">
          {conflicts.some((row) => row.path === diff.path) ? (
            <p className="hint">请先在电脑上解决冲突。</p>
          ) : (
            <button className="action" disabled={disabled} onClick={() => stage(diff)}>
              {diff.staged ? '取消暂存' : '暂存文件'}
            </button>
          )}
        </div>
      </>
    );
  return (
    <>
      {!compose && notice}
      <div className="scroll flex flex-col px-4 pb-4">
        {workspace.branch && (
          <div className="flex shrink-0 flex-wrap items-center justify-between">
            <button className="quiet" disabled={!connected || busy} onClick={() => setReview('history')}>
              提交历史与分支对比
            </button>
            {!!unstaged.length && (
              <button className="quiet" disabled={disabled} onClick={() => setReview('select')}>
                多选暂存
              </button>
            )}
          </div>
        )}
        {workspace.gitWarning && <p className="hint mt-4">{workspace.gitWarning}</p>}
        {!workspace.changes.length && props.refreshing && <State title="正在核对 Git 变更…" />}
        {!workspace.changes.length && !props.refreshing && !workspace.gitWarning && (
          <State icon={Check} title={workspace.branch ? '工作区干净' : '暂无 Git 变更'}>
            文件变更将在这里显示。
          </State>
        )}
        {(
          [
            ['conflict', '冲突', conflicts],
            ['staged', '已暂存', staged],
            ['unstaged', '未暂存', unstaged],
          ] as const
        ).map(([kind, title, rows]) => {
          const isStaged = kind === 'staged';
          const expanded = !collapsed[kind];
          const panelId = groupId + '-' + kind;
          return rows.length ? (
            <section key={kind} className="shrink-0">
              <div className="bg-surface sticky top-0 z-10 mt-2 flex min-h-11 flex-wrap items-center justify-between gap-x-1">
                <h2 className="min-w-fit flex-1">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={panelId}
                    className="group text-sub flex min-h-11 w-full items-center gap-1 text-sm font-medium whitespace-nowrap tabular-nums"
                    onClick={({ currentTarget }) => {
                      setCollapsed((previous) => ({ ...previous, [kind]: !previous[kind] }));
                      if (expanded) {
                        // Keep a sticky header in view when the long list under it disappears.
                        const section = currentTarget.closest('section');
                        requestAnimationFrame(() => section?.scrollIntoView({ block: 'nearest' }));
                      }
                    }}
                  >
                    <ChevronRight
                      size={16}
                      aria-hidden="true"
                      className="group-aria-expanded:rotate-90 motion-safe:transition-transform"
                    />
                    {title} · {rows.length}
                  </button>
                </h2>
                {kind !== 'conflict' && (
                  <div className="git-group-actions -mr-2 ml-auto flex items-center gap-1">
                    {kind === 'unstaged' && (
                      <button className="quiet text-bad" disabled={disabled} onClick={reviewDiscard}>
                        <Undo2 size={15} />
                        全部丢弃
                      </button>
                    )}
                    <button className="quiet" disabled={disabled} onClick={() => stageGroup(rows, !isStaged)}>
                      {isStaged ? <Minus size={16} /> : <Plus size={16} />}
                      {isStaged ? '全部取消暂存' : '全部暂存'}
                    </button>
                  </div>
                )}
              </div>
              {kind === 'conflict' && expanded && <p className="hint mb-2">冲突文件不参与批量操作，请在电脑上处理。</p>}
              <div id={panelId} className="grouped" hidden={!expanded}>
                {expanded &&
                  rows.map((c) => (
                    <div key={c.path} className="flex items-center">
                      <button disabled={disabled} className="row min-w-0 flex-1 gap-2 pr-0" onClick={() => openDiff(c)}>
                        <span className="text-sub font-mono text-xs">{c.status}</span>
                        <span className="min-w-0 flex-1 truncate text-sm">{c.path}</span>
                        <Stats change={c} />
                        <ChevronRight size={14} className="text-muted" />
                      </button>
                      {kind !== 'conflict' && (
                        <button
                          disabled={disabled}
                          className="icon text-accent"
                          aria-label={(isStaged ? '取消暂存 ' : '暂存 ') + c.path}
                          onClick={() => stage(c)}
                        >
                          {isStaged ? <Minus size={19} /> : <Plus size={19} />}
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            </section>
          ) : null;
        })}
      </div>
      {review === 'select' && <StageSelection pane={props} files={unstaged} close={() => setReview(undefined)} />}
      {review === 'history' && <HistoryReview key={host.generation} pane={props} close={() => setReview(undefined)} />}
      {discard && (
        <Sheet
          title="丢弃全部未暂存更改？"
          close={() => {
            if (!busy || !discard.version) setDiscard(undefined);
          }}
        >
          <p className="hint mb-2 font-medium">
            {host.device.name} · {basename(discard.snapshot.path)} · {discard.snapshot.branch || '当前分支'}
          </p>
          <p className="hint">
            共 <strong className="text-ink">{discard.action.entries.length}</strong>{' '}
            个文件。已跟踪文件会还原到暂存区版本，未暂存的编辑会丢失。已暂存的内容会保留。
          </p>
          {trash.length > 0 && <p className="text-bad mt-2 text-sm">其中 {trash.length} 个新增或未跟踪文件将移至主机废纸篓。</p>}
          <ul
            aria-label="将丢弃的文件"
            className="bg-panel my-3 max-h-[32dvh] divide-y overflow-auto overscroll-contain rounded-xl px-3 text-xs"
          >
            {[...trash, ...discard.action.entries.filter((entry) => !goesToTrash(entry))].map((entry) => (
              <li className="flex items-start gap-2 py-2" key={entry.path}>
                <span className="min-w-0 flex-1 font-mono break-all">{entry.path}</span>
                <span className={goesToTrash(entry) ? 'text-bad shrink-0' : 'text-sub shrink-0'}>
                  {goesToTrash(entry) ? '移至废纸篓' : '还原'}
                </span>
              </li>
            ))}
          </ul>
          {(!connected || stale) && (
            <p className="text-bad mb-3 text-sm" role="alert">
              连接已变化，请取消后重新核对。
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <button className="action secondary" disabled={busy && !!discard.version} onClick={() => setDiscard(undefined)}>
              取消
            </button>
            <button
              className="action bg-red-700 text-white"
              disabled={disabled || stale || !discard.version}
              onClick={confirmDiscard}
            >
              {busy && <LoaderCircle size={16} className="animate-spin" />}
              {!discard.version ? '正在核对' : busy ? '正在丢弃' : '确认丢弃'}
            </button>
          </div>
        </Sheet>
      )}
      {staged.length > 0 && (
        <div className="p-4 pt-2">
          <button
            className="action"
            disabled={disabled || !!conflicts.length}
            onClick={() => {
              setError('');
              setCompose({ ...workspace, files: staged });
            }}
          >
            <GitCommitHorizontal size={20} />
            提交已暂存的 {staged.length} 个文件
          </button>
        </div>
      )}
      {compose && (
        <CommitSheet
          pane={props}
          selection={compose}
          assistant={assistant}
          setAssistant={setAssistant}
          close={(error) => {
            setCompose(undefined);
            setError(error ?? '');
          }}
        />
      )}
    </>
  );
}
