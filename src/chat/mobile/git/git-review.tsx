import { ChevronLeft, ChevronRight, GitBranch } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FileChange, GitHistoryPage, WorkspaceDiff } from '../../../mygo';
import { stageEntries } from '../../features/source-control/lib/git-stage';
import { useAction, when } from '../shared/helpers';
import { Patch } from '../shared/patch';
import { Sheet } from '../shared/ui';
import type { PaneProps } from '../workbench';

type Props = { pane: PaneProps; close: () => void };
export function HistoryReview({ pane, close }: Props) {
  const { workspace, call, connected } = pane;
  const [history, setHistory] = useState<GitHistoryPage>();
  const [base, setBase] = useState('');
  const [diff, setDiff] = useState<WorkspaceDiff>();
  const { busy, run, notice, setError, error } = useAction();
  const branches = workspace.branches.filter((branch) => !branch.remote && branch.name !== workspace.branch);
  const path = workspace.path;
  const load = useCallback(
    async (page?: GitHistoryPage) => {
      const result = await call('gitHistory', path, {
        mode: 'head',
        refs: [],
        offset: page?.items.length ?? 0,
        token: page?.token ?? '',
      });
      if (result.historyChanged) throw new Error('提交历史已变化，请重新打开历史。');
      return { ...result, items: page ? [...page.items, ...result.items] : result.items };
    },
    [call, path],
  );
  useEffect(() => {
    let cancelled = false;
    void load().then(
      (value) => {
        if (!cancelled) setHistory(value);
      },
      (e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, setError]);
  return (
    <Sheet title={diff ? '代码差异' : '提交历史与分支对比'} close={close}>
      {notice}
      {diff ? (
        <>
          <button className="quiet" onClick={() => setDiff(undefined)}>
            <ChevronLeft size={16} />
            返回历史
          </button>
          <p className="hint">
            {diff.path} · +{diff.added} −{diff.removed}
          </p>
          <div className="max-h-[60dvh] overflow-auto font-mono text-[0.8125rem] leading-5">
            {diff.patch ? <Patch patch={diff.patch} initialWrap /> : <p className="hint">没有文本差异</p>}
          </div>
        </>
      ) : (
        <>
          <p className="hint text-xs">当前分支 {workspace.branch} · 对比从共同祖先到 HEAD 的提交，不含工作区修改。</p>
          <div className="mt-2 flex items-center gap-2">
            <select
              aria-label="基础分支"
              className="field flex-1"
              disabled={!branches.length || busy}
              value={base}
              onChange={(e) => setBase(e.target.value)}
            >
              <option value="">{branches.length ? '选择本地基础分支' : '没有其他本地分支'}</option>
              {branches.map((b) => (
                <option key={b.name}>{b.name}</option>
              ))}
            </select>
            <button
              className="quiet"
              disabled={busy || !connected || !base}
              onClick={() => void run(async () => setDiff(await call('readBranchDiff', path, base)))}
            >
              <GitBranch size={15} />
              对比
            </button>
          </div>
          <h3 className="section">当前分支提交</h3>
          {history ? (
            <>
              {!history.items.length && <p className="hint">还没有提交</p>}
              <div className="grouped max-h-[45dvh] overflow-y-auto">
                {history.items.map((row) => (
                  <button
                    key={row.hash}
                    className="row"
                    disabled={!connected || busy}
                    onClick={() => void run(async () => setDiff(await call('readCommitDiff', path, row.hash)))}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-sm wrap-anywhere">{row.subject}</span>
                      <span className="text-sub block truncate text-xs">
                        {row.hash.slice(0, 8)} · {row.author} · {when(row.time * 1000)}
                      </span>
                    </span>
                    <ChevronRight size={14} />
                  </button>
                ))}
              </div>
              {history.more && (
                <button
                  className="quiet"
                  disabled={!connected || busy}
                  onClick={() => void run(async () => setHistory(await load(history)))}
                >
                  加载更多提交
                </button>
              )}
            </>
          ) : error ? (
            <button
              className="quiet"
              disabled={busy || !connected}
              onClick={() => void run(async () => setHistory(await load()))}
            >
              读取提交历史
            </button>
          ) : (
            <p className="hint">正在读取提交历史…</p>
          )}
        </>
      )}
    </Sheet>
  );
}

export function StageSelection({ pane, close, files }: Props & { files: FileChange[] }) {
  const { workspace, host, connected, call, update, refresh } = pane;
  const [snapshot] = useState(() => ({ workspace, generation: host.generation, files }));
  const [chosen, setChosen] = useState(new Set<string>());
  const [invalid, setInvalid] = useState(false);
  const { busy, run, notice } = useAction();
  const stale = invalid || snapshot.workspace !== workspace || host.generation !== snapshot.generation;
  const selected = snapshot.files.filter((row) => chosen.has(row.path));
  const submit = () =>
    void run(async () => {
      if (stale || !selected.length || !connected || pane.refreshing) return;
      try {
        const next = await call('stageSelectedChanges', workspace.path, stageEntries(selected, true), true);
        update(next);
        close();
      } catch (error) {
        setInvalid(true);
        void refresh();
        throw error;
      }
    });
  return (
    <Sheet
      title="选择要暂存的文件"
      close={() => {
        if (!busy) close();
      }}
    >
      {notice}
      {stale && <p className="hint">工作区或连接已变化，请关闭后重新选择。</p>}
      <div className="grouped mb-3 max-h-[50dvh] overflow-y-auto">
        {snapshot.files.map((row) => (
          <label key={row.path} className="row text-sm">
            <input
              type="checkbox"
              className="size-5 shrink-0"
              disabled={busy || stale}
              checked={chosen.has(row.path)}
              onChange={() =>
                setChosen((prev) => {
                  const next = new Set(prev);
                  if (next.has(row.path)) next.delete(row.path);
                  else next.add(row.path);
                  return next;
                })
              }
            />
            <span className="min-w-0 flex-1 wrap-anywhere">{row.path}</span>
            <span className="text-sub text-xs">
              +{row.added} −{row.removed}
            </span>
          </label>
        ))}
      </div>
      <button className="action" disabled={busy || stale || !selected.length || !connected || pane.refreshing} onClick={submit}>
        暂存所选 {selected.length} 个文件
      </button>
    </Sheet>
  );
}
