import { useConfirm } from '../shared/confirm';
import { Check, Clipboard, Copy, Fingerprint, Laptop, LoaderCircle, ScanQrCode, ShieldCheck, Smartphone, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Device, PairingLink, Status } from '../../../mygo';
import { mobilePairLink } from '../../features/remote/lib/mobile-link';
import { usePairingExpiry } from '../../features/remote/lib/use-pairing-deadline';
import { platformLabel } from '../../shared/lib/remote-window';
import { fingerprint, message, type Client, type Preview } from './client';
import { Scanner } from './scanner';
import { Header, Notice, State } from '../shared/ui';
import { useAction, when } from '../shared/helpers';

export type PairMode = 'scan' | 'paste' | 'request' | 'menu';
function Identity({ device, phone = false }: { device: Device; phone?: boolean }) {
  const Icon = phone ? Smartphone : Laptop;
  return (
    <div className="bg-panel flex items-start gap-3 rounded-2xl p-4">
      <Icon className="mt-0.5" size={21} />
      <div className="min-w-0">
        <p className="text-base font-semibold wrap-anywhere">
          {phone ? '本机设备指纹' : device.name + ' · ' + platformLabel(device.os)}
        </p>
        <p className="text-sub mt-1 font-mono text-[0.8125rem] tracking-wide wrap-anywhere select-text">{fingerprint(device)}</p>
      </div>
    </div>
  );
}

export function PairActions({ open, disabled }: { open: (mode: PairMode) => void; disabled: boolean }) {
  return (
    <div className="flex shrink-0 flex-col gap-2 px-4 pb-1">
      <button className="action" disabled={disabled} onClick={() => open('scan')}>
        <ScanQrCode size={21} />
        扫描二维码
      </button>
      <button className="action secondary" disabled={disabled} onClick={() => open('paste')}>
        <Clipboard size={19} />
        粘贴配对链接
      </button>
      <button className="quiet text-sub" disabled={disabled} onClick={() => open('request')}>
        不在电脑旁？生成异地申请
      </button>
    </div>
  );
}

type PairProps = {
  client: Client;
  status: Status;
  initial: PairMode;
  incoming: string;
  close: () => void;
  connected: (id: string) => void;
};
export function Pair({ client, status, initial, incoming, close, connected }: PairProps) {
  const confirmAction = useConfirm(client);
  const [screen, setScreen] = useState<PairMode | 'review' | 'waiting'>(initial);
  const [input, setInput] = useState('');
  const [view, setView] = useState<Preview>();
  const [name, setName] = useState('');
  const [issued, setIssued] = useState<PairingLink>();
  const [expiredRevision, setExpiredRevision] = useState(0);
  const [copied, setCopied] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [checking, setChecking] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const version = useRef(0);
  const { busy, run, error, setError } = useAction();
  // Issuing a request and receiving a status event are independent. Keep the
  // signed link paired with its own deadline until the worker catches up.
  const revision = Math.max(issued?.revision ?? 0, status.requestRevision);
  const requestExpires =
    revision <= expiredRevision ? 0 : issued && issued.revision > status.requestRevision ? issued.expires : status.requestExpires;
  const request = requestExpires && issued?.revision === revision ? issued.link : '';
  const expireRequest = () => {
    setExpiredRevision(revision);
    setIssued(undefined);
    setCopied(false);
    if (screen === 'request') setError('申请已过期，请重新生成异地申请。');
  };
  const expireReview = () => {
    setScreen('paste');
    setView(undefined);
    setName('');
    setInput('');
    setPreviewError(view?.kind === 'grant' ? '异地授权已过期，请重新申请授权。' : '配对链接已过期，请粘贴新链接。');
  };
  usePairingExpiry(requestExpires, expireRequest);
  usePairingExpiry(screen === 'review' ? view?.expires : undefined, expireReview);
  const preview = useCallback(
    async (code: string) => {
      const key = ++version.current;
      setScreen('paste');
      setPreviewError('');
      setError('');
      setChecking(true);
      try {
        const raw = mobilePairLink(code, location.origin);
        const info = await client.preview(raw);
        if (key !== version.current) return;
        setInput(raw);
        setName('');
        setView(info);
        setScreen('review');
      } catch (e) {
        if (key === version.current) setPreviewError(message(e));
      } finally {
        if (key === version.current) setChecking(false);
      }
    },
    [client, setError],
  );
  useEffect(() => {
    const invalidate = () => {
      version.current++;
      controller.current?.abort();
    };
    let active = true;
    if (incoming)
      queueMicrotask(() => {
        if (active) void preview(incoming);
      });
    return () => {
      active = false;
      invalidate();
    };
  }, [incoming, preview]);
  const scan = useCallback(
    (text: string) => {
      void preview(text);
    },
    [preview],
  );
  const leave = () => {
    controller.current?.abort();
    controller.current = null;
    close();
  };
  const confirm = () =>
    void run(async () => {
      // A tap can run before a suspended tab's overdue timer.
      if (!view || view.expires * 1000 <= Date.now()) return expireReview();
      const abort = new AbortController();
      controller.current = abort;
      setScreen('waiting');
      try {
        const host = await client.pair(input, name.trim(), abort.signal);
        if (!abort.signal.aborted) connected(host);
      } catch (e) {
        if (!abort.signal.aborted) {
          setScreen('paste');
          setInput('');
          setView(undefined);
          setName('');
          throw e;
        }
      } finally {
        controller.current = null;
      }
    });
  const title = {
    menu: '添加电脑',
    scan: '扫描二维码',
    paste: '粘贴配对链接',
    review: '确认连接',
    waiting: '等待授权',
    request: '异地配对',
  }[screen];
  return (
    <>
      <Header title={title} back={leave} />
      <div className="scroll flex flex-col px-4 py-3">
        {screen === 'menu' && (
          <State icon={Laptop} title="配对另一台电脑">
            在电脑上打开 Work 的「设置 → 远程主机」，生成新的配对链接。
          </State>
        )}
        {screen === 'scan' && (
          <>
            <Scanner onCode={scan} />
            <button className="quiet mt-2" onClick={() => setScreen('paste')}>
              改用粘贴链接
            </button>
          </>
        )}
        {screen === 'paste' && (
          <div className="space-y-4">
            <p className="hint">在电脑的「设置 → 远程主机」中点「生成配对链接」。已有异地授权也可在这里粘贴。</p>
            <textarea
              className="field mono min-h-36 resize-none text-base"
              aria-label="配对链接或异地授权"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              maxLength={18000}
              placeholder="work://pair/v1#…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={checking}
            />
            <button className="action" disabled={checking || !input.trim()} onClick={() => void preview(input)}>
              {checking && <LoaderCircle className="animate-spin" size={18} />}查看主机
            </button>
            <Identity device={status.self} phone />
            <p className="hint">只粘贴来自自己电脑的链接。手机不需要中继密钥。</p>
          </div>
        )}
        {screen === 'review' && view && (
          <div className="space-y-4">
            <p className="hint">请核对电脑名称、设备指纹和中继地址。确认后，这台手机可以访问电脑上的项目、Git、终端和 AI。</p>
            <Identity device={view.device} />
            <div className="flex flex-col gap-1 text-sm">
              <span className="text-sub">公网加密中继</span>
              <span className="font-mono break-all">{view.relay}</span>
              <span className="text-sub mt-1">
                {view.kind === 'invite' ? '一次性链接' : '异地授权'} · {when(view.expires * 1000)} 前有效
              </span>
            </div>
            <label className="block text-sm">
              显示名称（可选）
              <input
                className="field mt-2"
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={view.device.name}
              />
            </label>
            <button className="action" onClick={confirm} disabled={busy}>
              <ShieldCheck size={20} />
              {view.kind === 'invite' ? '请求连接' : '导入授权并连接'}
            </button>
            <button className="action secondary" onClick={leave}>
              取消
            </button>
          </div>
        )}
        {screen === 'waiting' && (
          <div className="my-auto flex flex-col gap-4 pb-8">
            <State icon={Fingerprint} title={view?.kind === 'invite' ? '请在电脑上确认' : '正在导入授权'}>
              {view?.kind === 'invite'
                ? '核对下方手机指纹，确认一致后在电脑端点「允许连接」。请保持本页打开。'
                : '正在验证这份授权是否与本机申请匹配。'}
            </State>
            <Identity device={status.self} phone />
            <button className="action secondary" onClick={leave}>
              <X size={18} />
              取消等待
            </button>
          </div>
        )}
        {screen === 'request' && (
          <div className="space-y-4">
            <p className="hint">
              将申请带到电脑，在「设置 → 远程主机 →
              导入申请」中核对手机指纹并确认授权。再回到同一浏览器，粘贴电脑返回的授权，或扫描授权二维码。
            </p>
            <Identity device={status.self} phone />
            {request && (
              <>
                <textarea
                  className="field min-h-28 resize-none font-mono text-sm break-all"
                  aria-label="异地申请"
                  readOnly
                  value={request}
                  onFocus={(e) => e.target.select()}
                />
                <button
                  className="action"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (requestExpires * 1000 <= Date.now()) return expireRequest();
                      await navigator.clipboard.writeText(request);
                      if (requestExpires * 1000 > Date.now()) setCopied(true);
                    })
                  }
                >
                  {copied ? <Check /> : <Copy size={18} />}
                  {copied ? '已复制' : '复制申请'}
                </button>
              </>
            )}
            {requestExpires > 0 && (
              <p className="hint">已生成申请，请在 {when(requestExpires * 1000)} 前完成首次连接。重新生成会使之前的申请失效。</p>
            )}
            {!request && (
              <button
                disabled={busy}
                className="action"
                onClick={() =>
                  void run(async () => {
                    if (
                      requestExpires * 1000 > Date.now() &&
                      !(await confirmAction('重新生成会使原申请失效。确定继续？', {
                        title: '重新生成申请',
                        confirmLabel: '重新生成',
                      }))
                    )
                      return;
                    const next = await client.request();
                    setCopied(false);
                    setError('');
                    setIssued(next);
                  })
                }
              >
                {requestExpires ? '重新生成申请' : '生成异地申请'}
              </button>
            )}
            <button
              className="action secondary"
              onClick={() => {
                setError('');
                setScreen('paste');
              }}
            >
              粘贴电脑返回的授权
            </button>
            {requestExpires > 0 && (
              <button
                disabled={busy}
                className="quiet text-bad w-full"
                onClick={() =>
                  void run(async () => {
                    if (requestExpires * 1000 <= Date.now()) return expireRequest();
                    await client.cancelRequest(revision);
                    leave();
                  })
                }
              >
                撤销申请
              </button>
            )}
          </div>
        )}
        <Notice
          text={error || previewError}
          clear={() => {
            setError('');
            setPreviewError('');
          }}
        />
      </div>
      {screen === 'menu' && <PairActions open={setScreen} disabled={false} />}
    </>
  );
}
