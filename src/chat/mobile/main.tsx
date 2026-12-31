import {
  ChevronRight,
  Ellipsis,
  HelpCircle,
  Laptop,
  LoaderCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Host, Status } from '../../mygo';
import logo from '../icons/workbench.svg?no-inline';
import { platformLabel } from '../shared/lib/remote-window';
import { type connect, fingerprint, message, type Client } from './connection/client';
import { Pair, PairActions, type PairMode } from './connection/pair';
import { Header, Notice, Sheet, State } from './shared/ui';
import { useAction } from './shared/helpers';
import { ConfirmProvider, useConfirm } from './shared/confirm';
const Workbench = lazy(() =>
  import('./workbench').then(({ Workbench }) => ({ default: Workbench })).catch(() => ({ default: WorkspaceUnavailable })),
);

function WorkspaceUnavailable({ back }: { back: () => void }) {
  return (
    <State icon={WifiOff} title="工作区资源加载失败">
      <p>请恢复网络后重新加载。已保存的配对仍可使用。</p>
      <button className="quiet" onClick={back}>
        返回主机
      </button>
      <button className="quiet" onClick={() => location.reload()}>
        重新加载
      </button>
    </State>
  );
}

function takePairLink() {
  if (!location.hash) return '';
  const raw = location.href;
  history.replaceState(null, '', location.pathname);
  return raw;
}

function useViewport() {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    let frame = 0;
    let height = -1;
    let offset = -1;
    const resize = () => {
      frame = 0;
      // iOS dispatches scroll and resize together while the keyboard moves.
      // Read the viewport once per frame, before invalidating inherited styles.
      if (viewport.scale !== 1) return;
      const { height: nextHeight, offsetTop } = viewport;
      if (nextHeight !== height) root.style.setProperty('--view-height', nextHeight + 'px');
      if (offsetTop !== offset) root.style.setProperty('--view-offset', offsetTop + 'px');
      height = nextHeight;
      offset = offsetTop;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(resize);
    };
    resize();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
    };
  }, []);
}
type Connect = (progress: (value: number) => void, changed: () => void) => ReturnType<typeof connect>;
function App({ incoming, connection }: { incoming: string; connection: Connect }) {
  const confirmAction = useConfirm();
  const [client, setClient] = useState<Client>();
  const [status, setStatus] = useState<Status>();
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState(0);
  const [pair, setPair] = useState<PairMode | undefined>(incoming ? 'paste' : undefined);
  const [code, setCode] = useState(incoming);
  const [active, setActive] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const [help, setHelp] = useState(false);
  const [manage, setManage] = useState<Host>();
  const { run, busy, notice, setError } = useAction();
  const ref = useRef<Status | undefined>(undefined);
  useViewport();
  const refresh = useCallback(async (api: Client) => {
    const state = await api.status();
    if (JSON.stringify(ref.current) === JSON.stringify(state)) return;
    ref.current = state;
    setStatus(state);
  }, []);
  useLayoutEffect(() => {
    let api: Client;
    let stopped = false;
    let timer = 0;
    let reading = false;
    let dirty = false;
    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(() => void tick(), ms);
    };
    const tick = async () => {
      if (stopped) return;
      if (reading) {
        dirty = true;
        return;
      }
      reading = true;
      try {
        await refresh(api);
        if (stopped) return;
        setClient(api);
        const pending = ref.current?.hosts.some((host) => !host.connected);
        schedule(document.hidden ? 60000 : dirty ? 0 : pending ? 5000 : 30000);
      } catch (e) {
        if (!stopped) setFailure(message(e));
      } finally {
        reading = dirty = false;
      }
    };
    try {
      api = connection(setProgress, () => {
        // Multiple transitions can happen in one handshake. Read the final state.
        if (!document.hidden) schedule(40);
      });
    } catch (e) {
      queueMicrotask(() => setFailure(message(e)));
      return;
    }
    void tick();
    const wake = () => {
      setOnline(navigator.onLine);
      if (document.hidden || !navigator.onLine) return schedule(60000);
      for (const h of ref.current?.hosts ?? []) void api.reconnect(h.device.id).catch(() => {});
      schedule(0);
    };
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      api.close();
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [refresh, attempt, connection]);
  useEffect(() => {
    const changed = () => {
      const link = takePairLink();
      if (!link || pair || active) return;
      setCode(link);
      setHelp(false);
      setManage(undefined);
      setPair('paste');
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [pair, active]);
  function closePair() {
    setPair(undefined);
    setCode('');
  }
  const host = status?.hosts.find((h) => h.device.id === active);
  const loading = !client || !status;
  if (failure)
    return (
      <State icon={WifiOff} title="连接服务不可用">
        <p>{failure}</p>
        <button
          className="quiet mt-3"
          onClick={() => {
            // Keep an unconsumed QR fragment in memory if the initial download
            // failed. It has already been removed from the address bar.
            if (client) return location.reload();
            setProgress(0);
            setFailure('');
            setAttempt((n) => n + 1);
          }}
        >
          重新加载
        </button>
      </State>
    );
  if (pair && client && status)
    return (
      <Pair
        client={client}
        status={status}
        initial={pair}
        incoming={code}
        close={closePair}
        connected={(id) => {
          closePair();
          setActive(id);
          void refresh(client).catch((e) => setFailure(message(e)));
        }}
      />
    );
  if (client && host)
    return (
      <Suspense fallback={<State title="正在加载工作区" />}>
        <Workbench key={host.device.id} host={host} client={client} online={online} back={() => setActive('')} />
      </Suspense>
    );
  return (
    <>
      <Header title="远程主机">
        <button className="icon text-sub" aria-label="连接教程" onClick={() => setHelp(true)}>
          <HelpCircle size={21} />
        </button>
        {status?.hosts.length ? (
          <button className="icon bg-panel" aria-label="添加电脑" onClick={() => setPair('menu')}>
            <Plus size={22} />
          </button>
        ) : null}
      </Header>
      {!online && <Notice text="网络已断开，恢复联网后会自动重连。" />}
      {notice}
      {status?.hosts.length && client ? (
        <div className="scroll px-4 pb-4">
          <h2 className="section">已配对电脑</h2>
          <div className="grouped">
            {status.hosts.map((h) => {
              const up = h.connected && online;
              return (
                <div key={h.device.id} className="flex items-center pr-1">
                  <button
                    className="row min-w-0 flex-1"
                    onClick={() => {
                      setActive(h.device.id);
                      if (!up) void run(() => client.reconnect(h.device.id));
                    }}
                  >
                    <span className="bg-panel relative rounded-xl p-2.5">
                      <Laptop size={22} />
                      <span
                        className={`border-surface absolute right-0 bottom-0 size-3 rounded-full border-2 ${up ? 'bg-emerald-500' : 'bg-muted'}`}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-medium">{h.device.name}</span>
                      <span className="text-sub mt-0.5 block text-[0.8125rem] wrap-anywhere">
                        {platformLabel(h.device.os)} · {up ? `在线 · 加密中继 · ${h.latency} ms` : h.error || '正在连接…'}
                      </span>
                    </span>
                    <ChevronRight size={17} className="text-muted" />
                  </button>
                  <button className="icon text-sub" aria-label={'管理 ' + h.device.name} onClick={() => setManage(h)}>
                    <Ellipsis size={19} />
                  </button>
                </div>
              );
            })}
          </div>
          <p className="hint mt-5 flex gap-1.5">
            <ShieldCheck size={16} className="mt-1" />
            配对保存在当前浏览器。需要取消访问权时，请在电脑上撤销设备授权。
          </p>
          {manage && (
            <Sheet title={manage.device.name} close={() => setManage(undefined)}>
              <p className="hint">主机指纹 · {fingerprint(manage.device)}</p>
              <p className="hint my-2">手机指纹 · {fingerprint(status.self)}</p>
              <div className="mt-4 space-y-2">
                <button
                  className="action secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setManage(undefined);
                      await client.reconnect(manage.device.id);
                    })
                  }
                >
                  <RefreshCw size={18} />
                  重新连接
                </button>
                <button
                  className="action secondary text-bad"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (
                        !(await confirmAction(
                          '清除本浏览器的连接记录和此主机的草稿恢复副本。请在电脑上撤销授权以停止任务。确定移除？',
                          { title: '移除主机', confirmLabel: '移除', destructive: true },
                        ))
                      )
                        return;
                      setManage(undefined);
                      let draftError = false;
                      try {
                        const { mobileDraftStore } = await import('./chat/draft-recovery');
                        mobileDraftStore(localStorage).setEnabled(manage.device.id, false);
                      } catch {
                        draftError = true;
                      }
                      await client.forget(manage.device.id);
                      await refresh(client);
                      if (draftError) throw new Error('主机已移除，但草稿副本未能清除，请在浏览器设置中清除此网站的数据。');
                    })
                  }
                >
                  <Trash2 size={18} />
                  移除主机
                </button>
              </div>
            </Sheet>
          )}
        </div>
      ) : (
        <>
          <div className="scroll flex flex-col">
            <State icon={logo} title="连接你的电脑">
              在电脑上打开 Work，前往「设置 → 远程主机」，开启公网中继并生成配对链接。
            </State>
          </div>
          {loading && (
            <p className="text-sub mb-3 flex items-center justify-center gap-2 text-xs" role="status">
              <LoaderCircle size={14} className="animate-spin" />
              {progress === 100 ? '正在启动加密连接…' : progress ? '正在加载加密连接 · ' + progress + '%' : '正在加载加密连接…'}
            </p>
          )}
          <PairActions open={setPair} disabled={loading} />
        </>
      )}
      {help && (
        <Sheet title="用手机连接电脑" close={() => setHelp(false)}>
          <ol className="hint list-decimal space-y-3 px-5">
            <li>在电脑上打开项目，进入「设置 → 远程主机」，确认已显示「中继已连接」。</li>
            <li>
              点「生成配对链接」，用手机扫描二维码，或在 10 分钟内粘贴完整链接。如果两台设备不在身边，可先在手机上生成异地申请。
            </li>
            <li>核对主机信息，点「请求连接」。在电脑上确认手机指纹一致后点「允许连接」。</li>
            <li>保持电脑唤醒、联网并运行 Work。回到同一浏览器就能接回项目和正在运行的任务。</li>
          </ol>
          {status && (
            <p className="bg-panel mt-5 flex items-center gap-1.5 rounded-xl px-3 py-3 font-mono text-xs">
              <Smartphone size={16} />
              {fingerprint(status.self)}
            </p>
          )}
          <button
            className="action mt-4"
            onClick={() => {
              setError('');
              setHelp(false);
            }}
          >
            知道了
          </button>
        </Sheet>
      )}
    </>
  );
}
export function mount(incoming: string, connection: Connect) {
  createRoot(document.getElementById('root')!).render(
    <main className="phone" style={{ transform: 'translateY(var(--view-offset, 0px))' }}>
      <ConfirmProvider>
        <App incoming={incoming} connection={connection} />
      </ConfirmProvider>
    </main>,
  );
}
