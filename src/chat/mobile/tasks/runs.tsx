import { useConfirm } from '../shared/confirm';
import { useEffect, useState } from 'react';
import { message, unsupported, UnknownOutcome } from '../connection/client';
import type { PaneProps } from '../workbench';
import type { MobileRuns, MobileWorker } from '../connection/client';
export function Runs({ pane }: { pane: PaneProps }) {
  const [id, select] = useState('');
  const [data, show] = useState<MobileRuns>();
  const [notice, report] = useState('');
  const [offline, fail] = useState('');
  const [hidden, hide] = useState(false);
  const [answer, write] = useState<Record<string, string>>({});
  const {
    call,
    connected,
    workspace: { path },
  } = pane;
  const confirmAction = useConfirm(JSON.stringify([path, id, connected, data?.revision]));
  const key = 'work:mobile-receipt:v1:' + JSON.stringify([pane.host.device.id, path, id]);
  const [busy, lock] = useState(false);
  const [version, reload] = useState(0);
  useEffect(() => {
    if (!connected || hidden) return;
    let active = true,
      timer: number | undefined;
    async function read() {
      try {
        const receipt = sessionStorage.getItem(key) ?? '';
        const row = await call('mobileRuns', path, id, receipt);
        if (!active) return;
        if (!row || typeof row.grant !== 'string') {
          hide(true);
          return;
        }
        show(row);
        fail('');
        if (receipt && row.received && receipt === sessionStorage.getItem(key)) {
          sessionStorage.removeItem(key);
          report(row.failure || '主机已确认操作');
        } else if (receipt) report('等待主机回执，请核对任务状态。不会自动重发。');
      } catch (e) {
        if (!active) return;
        if (unsupported(e)) {
          hide(true);
          return;
        }
        fail(message(e));
      }
      if (active) timer = window.setTimeout(() => void read(), id ? 2500 : 6500);
    }
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [call, connected, id, key, path, hidden, version]);
  async function act(w: MobileWorker, action: string) {
    if (!data?.grant || busy || !connected) return;
    if (
      action === 'stop' &&
      !(await confirmAction('停止这个工作者？', { title: '停止工作者', confirmLabel: '停止', destructive: true }))
    )
      return;
    if (action === 'allow' && !(await confirmAction('允许此工作者执行请求的操作？', { title: '允许操作', confirmLabel: '允许' })))
      return;
    lock(true);
    try {
      if (sessionStorage.getItem(key)) {
        report('请先核对上次操作');
        return;
      }
      const request = crypto.randomUUID();
      sessionStorage.setItem(key, request);
      await call('mobileAction', {
        id: request,
        project: path,
        run: id,
        revision: data.revision,
        grant: data.grant,
        worker: w.id,
        dispatch: w.dispatch,
        exchange: w.pending?.id ?? '',
        action,
        answer: action === 'reply' ? (answer[w.pending!.id] ?? '') : '',
      });
      sessionStorage.removeItem(key);
      report('主机已确认操作');
    } catch (e) {
      if (!(e instanceof UnknownOutcome)) sessionStorage.removeItem(key);
      report(message(e));
    } finally {
      lock(false);
      reload((x) => x + 1);
    }
  }
  if (hidden) return null;
  function open(value: string) {
    show(undefined);
    select(value);
    report('');
    write({});
  }
  return (
    <details className="mb-3 rounded-xl border p-3 text-sm">
      <summary>当前项目编排 {data?.runs?.length ?? ''}</summary>
      {offline && <button onClick={() => reload((n) => n + 1)}>{offline} · 重试</button>}
      {!data && !offline && <p>{connected ? '加载中…' : '等待重连'}</p>}
      {id && (
        <button className="min-h-11" disabled={busy} onClick={() => open('')}>
          返回编排列表
        </button>
      )}
      {data?.runs?.length === 0 && <p>暂无编排</p>}
      {data?.runs?.map((r) => (
        <button key={r.id} className="block min-h-11 w-full border-t text-left wrap-anywhere" onClick={() => open(r.id)}>
          {r.goal} · {r.status} {r.waiting > 0 && ' · 待处理 ' + r.waiting}
        </button>
      ))}
      {data?.summary && <p className="whitespace-pre-wrap">{data.summary}</p>}
      {notice && <p role="status">{notice}</p>}
      {data?.workers?.map((w) => (
        <article key={w.id} className="border-t py-2 wrap-anywhere">
          <p>
            任务 {w.index + 1} · {w.agent} · {w.status}
          </p>
          {!!w.dependencies?.length && <p>依赖 {w.dependencies.map((x) => x + 1).join('、')}</p>}
          <pre className="max-h-52 overflow-auto whitespace-pre-wrap">{w.output || w.error}</pre>
          {w.files?.map((f) => (
            <p key={f.path}>
              {f.path} +{f.added} / -{f.removed}
            </p>
          ))}
          {w.pending && <p>待处理 · {w.pending.question}</p>}
          {data.grant && !w.done ? (
            <fieldset disabled={busy || !connected || !!offline} className="flex flex-wrap gap-3">
              {w.pending ? (
                w.pending.kind === 'ask' ? (
                  <>
                    <input
                      className="field"
                      placeholder="答复工作者"
                      value={answer[w.pending.id] ?? ''}
                      onChange={(e) => write({ ...answer, [w.pending!.id]: e.target.value })}
                    />
                    <button onClick={() => void act(w, 'reply')}>发送答复</button>
                  </>
                ) : (
                  <>
                    <button onClick={() => void act(w, 'allow')}>允许</button>
                    <button onClick={() => void act(w, 'deny')}>拒绝</button>
                  </>
                )
              ) : (
                <button onClick={() => void act(w, w.held ? 'resume' : 'pause')}>{w.held ? '继续' : '暂停'}</button>
              )}
              <button className="min-h-11" onClick={() => void act(w, 'stop')}>
                停止
              </button>
            </fieldset>
          ) : (
            !w.done && <p className="hint">连接状态正在恢复，稍后即可控制</p>
          )}
        </article>
      ))}
    </details>
  );
}
