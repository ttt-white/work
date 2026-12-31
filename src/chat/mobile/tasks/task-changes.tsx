import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { message, type TaskChanges as Changes } from '../connection/client';
import { Patch } from '../shared/patch';
import type { PaneProps } from '../workbench';

type Props = { pane: PaneProps; id: string };
function useChanges({ pane, id }: Props, changeId: string, revision: number) {
  const [data, setData] = useState<Changes>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { client, host, connected, visible } = pane;
  const device = host.device.id;
  useEffect(() => {
    if (!visible || !connected || !revision) return;
    const controller = new AbortController();
    const { signal } = controller;
    void client
      .call(device, host.generation, signal)('readTaskChanges', id, changeId)
      .then(
        (next) => {
          if (!signal.aborted) {
            setData(next);
            setError('');
          }
        },
        (e) => {
          if (!signal.aborted) setError(message(e));
        },
      );
    return () => controller.abort();
  }, [client, device, host.generation, connected, visible, revision, id, changeId, attempt]);
  const notice = error ? (
    <button className="quiet" disabled={!connected} onClick={() => setAttempt((n) => n + 1)}>
      <RefreshCw size={15} />
      重试 · {error}
    </button>
  ) : null;
  return { data, notice };
}
function ChangePatch({ pane, id, changeId, revision }: Props & { changeId: string; revision: number }) {
  const { data, notice } = useChanges({ pane, id }, changeId, revision);
  const item = data?.changes[0];
  return (
    <div className="max-h-80 overflow-auto font-mono text-[0.8125rem] leading-5">
      {notice}
      {!data && !notice && <p className="hint px-2">{pane.connected ? '正在读取差异…' : '等待重连'}</p>}
      {item?.truncated && <p className="hint px-2">补丁超出主机缓存，仅保留部分内容。</p>}
      {item?.patch && <Patch patch={item.patch} initialWrap />}
    </div>
  );
}
export function TaskChanges({ pane, id }: Props) {
  const info = pane.feed.states?.get(id);
  const revision = info?.changeRevision ?? 0;
  const [expanded, setExpanded] = useState(true);
  const { data, notice } = useChanges({ pane, id }, '', expanded ? revision : 0);
  const [selected, setSelected] = useState('');
  const activeRow = useRef<HTMLButtonElement>(null);
  const navigate = useRef(false);
  const showPatch = (target: string) => {
    navigate.current = true;
    setSelected(target);
  };
  useLayoutEffect(() => {
    if (navigate.current) activeRow.current?.scrollIntoView({ block: 'start' });
    navigate.current = false;
  }, [selected]);
  if (!revision || (!info?.changeCount && !data?.truncated)) return null;
  const rows = data?.changes ?? [];
  const patches = rows.filter((c) => c.hasPatch);
  const index = patches.findIndex((c) => c.id === selected);
  return (
    <div className="shrink-0 rounded-2xl border" data-task-changes="">
      <button
        aria-expanded={expanded}
        className="flex min-h-11 w-full items-center gap-2 px-3 text-sm font-medium"
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}本轮文件变更 · {info?.changeCount}
      </button>
      {expanded && (
        <>
          {notice}
          {!data && !notice && <p className="hint px-3">{pane.connected ? '正在读取变更清单…' : '等待重连'}</p>}
          {data?.truncated && <p className="hint px-3">变更清单已截断，部分记录超出主机缓存。</p>}
          {rows.map((c) => (
            <div key={c.id} className="border-t">
              <button
                className="flex min-h-11 w-full items-center gap-2 px-3 text-left font-mono text-xs"
                ref={selected === c.id ? activeRow : undefined}
                disabled={!c.hasPatch}
                aria-expanded={selected === c.id}
                onClick={() => setSelected(selected === c.id ? '' : c.id)}
              >
                <span className="text-sub">{{ added: 'A', modified: 'M', deleted: 'D' }[c.kind]}</span>
                <span className="min-w-0 flex-1 wrap-anywhere">{c.path}</span>
                {c.hasPatch ? (
                  <>
                    {c.truncated && <span className="text-sub">部分</span>}
                    <span className="text-good">+{c.added}</span>
                    <span className="text-bad">−{c.removed}</span>
                    <ChevronRight size={14} className={selected === c.id ? 'rotate-90' : ''} />
                  </>
                ) : (
                  <span>{c.truncated ? '补丁已截断' : '未返回差异'}</span>
                )}
              </button>
              {selected === c.id && pane.visible && <ChangePatch pane={pane} id={id} changeId={c.id} revision={revision} />}
            </div>
          ))}
          {patches.length > 0 && (
            <div className="flex flex-wrap justify-between border-t px-1">
              {index < 0 ? (
                <button className="quiet" onClick={() => showPatch(patches[0]!.id)}>
                  查看全部差异
                </button>
              ) : (
                <>
                  <button className="quiet" disabled={index === 0} onClick={() => showPatch(patches[index - 1]!.id)}>
                    上一项
                  </button>
                  <span className="text-sub self-center text-xs">
                    {index + 1} / {patches.length}
                  </span>
                  <button
                    className="quiet"
                    disabled={index === patches.length - 1}
                    onClick={() => showPatch(patches[index + 1]!.id)}
                  >
                    下一项
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
