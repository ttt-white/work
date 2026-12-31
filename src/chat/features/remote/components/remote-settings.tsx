import { useCallback, useEffect, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { Check, Copy, Ellipsis, KeyRound, Laptop, Link2, LoaderCircle, Plus, Server, ShieldCheck, Wifi } from 'lucide-react';
import { events, RemoteService, type Approval, type Device, type PairingLink, type Settings, type Status } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/chat/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/chat/ui/dropdown-menu';
import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import { SelectField } from '@/chat/ui/select';
import { SettingsCard, SettingsRow, SettingsToggle } from '../../settings/components/settings-layout';
import { RemoteConnectionGuide } from './remote-connection-guide';
import { RemoteMobileQR } from './remote-mobile-qr';
import { RemoteHostSetup } from './remote-host-setup';
import { settingsForSave } from '../lib/connection-settings';
import { usePairingDeadline } from '../lib/use-pairing-deadline';
import { mobileEntry } from '../lib/mobile-link';
import { linkLabel, platformLabel } from '../../../shared/lib/remote-window';

const modes = [
  { value: 'lan', label: '仅局域网' },
  { value: 'relay', label: '公网加密中继' },
  { value: 'auto', label: '自动选择' },
];
const until = (expiry: number) =>
  new Date(expiry * 1000).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const fingerprint = (device: Device) => device.id.slice(0, 20).match(/.{4}/g)?.join(' ').toUpperCase();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
type Panel = 'add' | 'request' | 'grant' | 'invite' | 'revoke' | 'forget' | 'disable' | 'approve';
const titles: Record<Panel, string> = {
  add: '添加远程主机',
  request: '在这台电脑申请访问',
  grant: '授权异地设备',
  invite: '即时配对',
  revoke: '撤销设备授权',
  forget: '移除远程主机',
  disable: '关闭共享',
  approve: '确认配对',
};
const descriptions: Record<Panel, string> = {
  add: '粘贴主机生成的配对链接或异地授权。只接受来自自己可信设备的链接。',
  request: '将申请带到共享主机，在「导入申请」里核对指纹并批准。带回授权后，选择「添加主机」。',
  grant: '粘贴另一台设备生成的申请。请在两台设备上核对指纹，确认一致后再授权。',
  invite: '请在 10 分钟内扫码或将链接粘贴到另一台设备。连接时回到这里确认设备。链接只能使用一次。',
  revoke: '将断开该设备并停止它在主机上的终端及 AI 任务。下次连接需要重新配对。',
  forget: '从本机移除连接信息。若要停止远程任务并取消访问权，请在共享主机上撤销授权。',
  disable: '所有远程连接将断开，远程终端和 AI 任务将停止。已授权的设备会保留。',
  approve:
    '核对申请设备上显示的指纹。授权后，对方拥有当前系统账户的完整远程工作区权限，可浏览所有可访问目录、使用文件、终端、Git 和 AI，并控制已有对话和编排，无需额外功能授权。',
};
function LinkOutput({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs">
        <span>{label}</span>
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(value))
              .then(
                () => setCopied(true),
                () => setError(true),
              )
          }
        >
          {copied ? <Check /> : <Copy />}
          {copied ? '已复制' : '复制'}
        </Button>
      </div>
      <Textarea
        aria-label={label}
        value={value}
        readOnly
        variant="code"
        className="h-24 resize-none text-xs break-all md:text-xs"
        onFocus={(e) => e.currentTarget.select()}
      />
      {error && <p className="text-destructive text-xs">请选中上方内容手动复制。</p>}
    </div>
  );
}
function DeviceCheck({ device }: { device: Device }) {
  return (
    <div className="bg-muted/60 space-y-1 rounded-md p-3 text-xs">
      <div className="truncate font-medium">
        {device.name} · {platformLabel(device.os)}
      </div>
      <div className="text-muted-foreground font-mono select-text">{fingerprint(device)}</div>
    </div>
  );
}

export function RemoteSettings() {
  const [hostSetup, setHostSetup] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [draft, setDraft] = useState<Settings>();
  const [token, setToken] = useState('');
  const [panel, setPanel] = useState<Panel>();
  const [device, setDevice] = useState<Device>();
  const [review, setReview] = useState<Approval | 'expired'>();
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [issued, setIssued] = useState<PairingLink>();
  const [grant, setGrant] = useState('');
  const output = issued?.link ?? grant;
  const [error, setError] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const seq = useRef(0);
  const mounted = useRef(true);
  const pendingSave = useRef<{ draft: Settings | undefined; token: string; after: number } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingSave.current = null;
    };
  }, []);
  const refresh = useCallback(async () => {
    const revision = ++seq.current;
    try {
      const next = await RemoteService.status();
      if (mounted.current && seq.current === revision) {
        setStatus((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
        setLoadingError('');
        const saved = pendingSave.current;
        // A newer background read can confirm the save if it superseded the action's own refresh.
        if (saved && revision > saved.after) {
          pendingSave.current = null;
          setToken((current) => (current === saved.token ? '' : current));
          setDraft((current) => (current === saved.draft ? undefined : current));
        }
      }
    } catch (e) {
      if (mounted.current && seq.current === revision) setLoadingError(message(e));
    }
  }, []);
  const cancelWaiting = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  useEffect(() => {
    if (!isMyGo()) return;
    let timer: number | undefined;
    let stopped = false;
    let reading = false;
    let changed = false;
    const paused = () => stopped || document.hidden;
    const wake = () => {
      window.clearTimeout(timer);
      if (paused()) return;
      if (reading) {
        changed = true;
        return;
      }
      timer = window.setTimeout(() => void read(), 0);
    };
    async function read() {
      if (paused()) return;
      reading = true;
      await refresh();
      reading = false;
      if (paused()) return;
      timer = window.setTimeout(() => void read(), changed ? 0 : 30000);
      changed = false;
    }
    const invalidate = () => {
      seq.current++;
    };
    const off = events.remoteStatusChanged.on(wake);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    wake();
    return () => {
      stopped = true;
      invalidate();
      off();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.clearTimeout(timer);
      cancelWaiting();
    };
  }, [refresh, cancelWaiting]);
  const inviteExpired = usePairingDeadline(status?.inviteExpires, refresh);
  const requestExpired = usePairingDeadline(status?.requestExpires, refresh);
  const reviewExpired = usePairingDeadline(review && review !== 'expired' ? review.expires : undefined, refresh);
  const close = () => {
    cancelWaiting();
    setPanel(undefined);
    setReview(undefined);
    setLink('');
    setIssued(undefined);
    setGrant('');
    setName('');
    setError('');
    setDevice(undefined);
  };
  function show(next: Panel, d?: Device) {
    close();
    setDevice(d);
    setPanel(next);
  }
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      if (mounted.current) await refresh();
    } catch (e) {
      if (mounted.current && !(e instanceof DOMException && e.name === 'AbortError')) setError(message(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  if (!status)
    return (
      <div className="space-y-6" data-remote-settings="">
        <RemoteConnectionGuide available={false} />
        {!isMyGo() ? (
          <SettingsCard title="此电脑">
            <SettingsRow
              icon={<Laptop className="size-4" />}
              title="请在桌面版 Work 中配置远程连接"
              description="设备配对与共享设置需在桌面端管理。"
            />
          </SettingsCard>
        ) : (
          <div role="status" className="text-muted-foreground text-sm">
            {loadingError || '正在读取设备信息…'}
            {loadingError && (
              <Button size="xs" variant="outline" onClick={() => void refresh()}>
                重试
              </Button>
            )}
          </div>
        )}
      </div>
    );
  const settings = draft ?? status.settings;
  const edit = (change: Partial<Settings>) => setDraft({ ...settings, ...change });
  const entry = status.settings.mode === 'lan' ? '' : mobileEntry(status.settings.relay);
  const enabled = status.settings.enabled;
  const dirty = !!draft || !!token;
  const ready = enabled && (status.addresses.length > 0 || status.relayOnline);
  // A pending approval may belong to another window's replacement invite.
  const invalidInvite = inviteExpired || !status.inviteExpires || issued?.revision !== status.inviteRevision;
  const awaiting = panel === 'invite' && invalidInvite ? undefined : status.pending;
  const approval =
    panel === 'approve' || panel === 'invite' ? awaiting : review === 'expired' || reviewExpired ? undefined : review;
  const current = panel === 'invite' && awaiting ? 'approve' : panel;
  const save = (enable: boolean) =>
    run(async () => {
      await RemoteService.configure({ ...settingsForSave(settings, status.settings), enabled: enable }, token);
      if (mounted.current) pendingSave.current = { draft, token, after: seq.current };
    });
  const generate = (kind: 'invite' | 'request') =>
    void run(async () => {
      const value = await RemoteService[kind]();
      show(kind);
      setIssued(value);
    });
  const confirm = () =>
    void run(async () => {
      switch (current) {
        case 'add': {
          const controller = new AbortController();
          pending.current = controller;
          try {
            await RemoteService.pair.with({ signal: controller.signal })(name.trim(), link.trim());
          } catch (e) {
            if (controller.signal.aborted) return;
            throw e;
          } finally {
            if (pending.current === controller) pending.current = null;
          }
          break;
        }
        case 'grant':
          if (!review) {
            setReview(await RemoteService.inspect(link.trim()));
          } else if (review === 'expired' || Date.now() >= review.expires * 1000) {
            setReview('expired');
          } else {
            setGrant(await RemoteService.grant(link.trim()));
          }
          return;
        case 'approve':
          if (awaiting) await RemoteService.decide(awaiting.device.id, true);
          break;
        case 'forget':
          if (device) await RemoteService.forget(device.id);
          break;
        case 'revoke':
          if (device) await RemoteService.revoke(device.id);
          break;
        case 'disable':
          await RemoteService.configure({ ...status.settings, enabled: false }, '');
          setDraft(undefined);
          setToken('');
          break;
        default:
          break;
      }
      close();
    });
  const destructive = current === 'disable' || current === 'forget' || current === 'revoke';
  const expired =
    (current === 'invite' && invalidInvite) ||
    (current === 'request' && (requestExpired || !status.requestExpires || issued?.revision !== status.requestRevision)) ||
    (current === 'grant' && (review === 'expired' || reviewExpired));
  const feedback = error || loadingError;
  return (
    <div className="space-y-6" data-remote-settings="">
      <RemoteConnectionGuide available entry={entry} />
      {!enabled && status.warning && (
        <p role="status" className="text-muted-foreground text-xs leading-5">
          {status.warning}
        </p>
      )}
      <SettingsCard id="remote-sharing" title="此电脑">
        <SettingsRow
          icon={<Laptop className="size-4" />}
          title={status.self.name}
          description={`${platformLabel(status.self.os)} · 设备指纹 ${fingerprint(status.self)}`}
          control={
            <div className="flex items-center gap-2 text-xs">
              <span>允许远程连接</span>
              <SettingsToggle
                label="允许远程连接"
                checked={enabled}
                disabled={busy}
                onChange={(next) => {
                  if (!next) show('disable');
                  else void save(true);
                }}
              />
            </div>
          }
        />
        <div className="space-y-3 px-5 py-4 text-xs">
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span>设备名称</span>
              <Input value={settings.name} density="compact" maxLength={64} onChange={(e) => edit({ name: e.target.value })} />
            </label>
            <div className="flex flex-col gap-1">
              <span>连接方式</span>
              <SelectField
                label="连接方式"
                size="xs"
                options={modes}
                className="w-full"
                value={settings.mode}
                change={(mode) => edit({ mode })}
              />
            </div>
          </div>
          {settings.mode !== 'lan' && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span>中继服务器</span>
                  <Input
                    autoComplete="off"
                    density="compact"
                    value={settings.relay}
                    placeholder="relay.example.com"
                    onChange={(e) => edit({ relay: e.target.value })}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span>中继密钥</span>
                  <Input
                    autoComplete="new-password"
                    type="password"
                    density="compact"
                    value={token}
                    placeholder={
                      status.hasToken && settings.relay === status.settings.relay && settings.pin === status.settings.pin
                        ? '已保存，留空保持不变'
                        : 'WORK_RELAY_TOKEN'
                    }
                    onChange={(e) => setToken(e.target.value)}
                  />
                </label>
              </div>
              <label className="flex flex-col gap-1">
                <span>服务器证书指纹（可选）</span>
                <Input
                  density="compact"
                  variant="code"
                  value={settings.pin}
                  placeholder="自签名证书请填写 SHA-256 指纹"
                  onChange={(e) => edit({ pin: e.target.value })}
                />
              </label>
            </>
          )}
          {settings.mode !== 'relay' && (
            <label className="flex items-center gap-3">
              <span>局域网端口</span>
              <Input
                className="w-24"
                type="number"
                min={1024}
                max={65535}
                density="compact"
                value={settings.port || ''}
                onChange={(e) => edit({ port: Number(e.target.value) })}
              />
              {settings.mode === 'auto' && <span className="text-muted-foreground">优先直连，失败时使用中继</span>}
            </label>
          )}
          <div className="flex items-center justify-between gap-4">
            <p className="text-muted-foreground leading-5">仅授权自己的可信设备。远程终端和 AI 使用当前系统账户的权限。</p>
            {dirty && (
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setDraft(undefined);
                    setToken('');
                    setError('');
                  }}
                >
                  取消
                </Button>
                <Button size="xs" disabled={busy} onClick={() => void save(enabled)}>
                  {enabled ? '应用并重连' : '保存设置'}
                </Button>
              </div>
            )}
          </div>
        </div>
        {enabled && (
          <SettingsRow
            title={
              status.relayOnline
                ? '中继已连接'
                : status.settings.mode === 'lan'
                  ? ready
                    ? '局域网共享'
                    : '局域网未连接'
                  : status.warning
                    ? '中继未连接'
                    : '正在连接中继…'
            }
            icon={<Wifi className={ready ? 'size-4 text-emerald-500' : 'text-muted-foreground size-4'} />}
            description={[status.warning, ...status.addresses].filter(Boolean).join(' · ') || '保持 Work 运行即可接受连接'}
            control={
              <>
                <Button size="xs" variant="outline" disabled={busy || !ready || dirty} onClick={() => show('grant')}>
                  导入申请
                </Button>
                <Button size="xs" disabled={busy || !ready || dirty} onClick={() => generate('invite')}>
                  <Link2 />
                  生成配对链接
                </Button>
              </>
            }
          />
        )}
        {awaiting && (
          <SettingsRow
            title={`${awaiting.device.name} 请求连接`}
            description="请核对两端设备指纹"
            icon={<ShieldCheck className="size-4" />}
            control={
              <Button size="xs" onClick={() => show('approve')}>
                审核请求
              </Button>
            }
          />
        )}
        {status.inviteExpires > 0 && !inviteExpired && !awaiting && (
          <SettingsRow
            title="即时配对链接已生成"
            description={`${until(status.inviteExpires)} 前有效`}
            control={
              <Button
                size="xs"
                variant="outline"
                onClick={() => void run(() => RemoteService.cancelPair('invite', status.inviteRevision))}
              >
                撤销链接
              </Button>
            }
          />
        )}
      </SettingsCard>
      {!current && feedback && (
        <p role="alert" className="text-destructive text-xs">
          {feedback}
        </p>
      )}
      <SettingsCard
        id="remote-servers"
        title="远程服务器"
        action={
          <div className="flex items-center gap-2">
            <Button size="xs" variant="outline" onClick={() => generate('request')} disabled={busy}>
              <KeyRound />
              生成异地申请
            </Button>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => show('add')}>
              <Plus />
              添加主机
            </Button>
          </div>
        }
      >
        {status.requestExpires > 0 && !requestExpired && (
          <SettingsRow
            title="等待异地授权"
            description={`请在 ${until(status.requestExpires)} 前添加主机。重新生成申请会使旧申请失效。`}
            control={
              <Button
                size="xs"
                variant="outline"
                onClick={() => void run(() => RemoteService.cancelPair('request', status.requestRevision))}
              >
                撤销申请
              </Button>
            }
          />
        )}
        {status.hosts.length === 0 && (
          <SettingsRow
            title="尚未添加远程主机"
            icon={<Server className="size-4" />}
            description="在另一台电脑上开启共享。无法同时操作两台电脑时，先在这里生成异地申请。"
          />
        )}
        {status.hosts.map((h) => (
          <SettingsRow
            key={h.device.id}
            icon={
              <span className={h.connected ? 'size-2 rounded-full bg-emerald-500' : 'bg-muted-foreground size-2 rounded-full'} />
            }
            title={h.device.name}
            description={`${platformLabel(h.device.os)} · ${h.connected ? linkLabel(h.via) + ' · ' + h.latency + ' ms' : h.error || '正在连接…'}`}
            control={
              <>
                <Button
                  size="xs"
                  disabled={busy}
                  variant="outline"
                  onClick={() => void run(() => RemoteService.open(h.device.id))}
                >
                  {h.connected ? '打开' : '重连并打开'}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon-xs" variant="ghost-muted" aria-label={`管理 ${h.device.name}`}>
                      <Ellipsis />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void run(() => RemoteService.reconnect(h.device.id))}>
                      重新连接
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => show('forget', h.device)}>移除主机</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            }
          />
        ))}
      </SettingsCard>
      {status.authorized.length > 0 && (
        <SettingsCard title="已授权设备">
          {status.authorized.map(({ device: d, expires }) => (
            <SettingsRow
              key={d.id}
              title={d.name}
              icon={<ShieldCheck className="size-4" />}
              description={`${platformLabel(d.os)} · ${fingerprint(d)}${expires ? ' · 待首次连接，' + until(expires) + ' 前有效' : ''}`}
              control={
                <div className="flex flex-wrap gap-1">
                  <Button size="xs" variant="outline" onClick={() => show('revoke', d)}>
                    撤销授权
                  </Button>
                </div>
              }
            />
          ))}
        </SettingsCard>
      )}
      {hostSetup && (
        <RemoteHostSetup
          requestRevision={requestExpired ? 0 : status.requestRevision}
          initial={status.settings}
          close={() => setHostSetup(false)}
          refresh={refresh}
        />
      )}
      <Dialog
        open={!!current}
        onOpenChange={(open) => {
          if (!open && (!busy || pending.current)) close();
        }}
      >
        {current && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="font-medium">{titles[current]}</DialogTitle>
              <DialogDescription className="text-muted-foreground text-sm leading-6">{descriptions[current]}</DialogDescription>
            </DialogHeader>
            {current === 'add' && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  close();
                  setHostSetup(true);
                }}
              >
                Windows 无界面主机
              </Button>
            )}
            {current === 'add' && (
              <label className="text-form flex flex-col gap-1">
                <span>服务器名称</span>
                <Input
                  disabled={busy}
                  value={name}
                  maxLength={64}
                  placeholder="留空使用主机名称"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {(current === 'add' || (current === 'grant' && !review)) && (
              <label className="text-form flex flex-col gap-1">
                <span>{current === 'add' ? '配对链接或异地授权' : '异地申请'}</span>
                <Textarea
                  autoComplete="off"
                  spellCheck={false}
                  variant="code"
                  disabled={busy}
                  placeholder="work://pair/v1#…"
                  value={link}
                  className="h-28 resize-none text-xs break-all md:text-xs"
                  onChange={(e) => setLink(e.target.value)}
                />
              </label>
            )}
            {(current === 'request' || current === 'add') && <DeviceCheck device={status.self} />}
            {current === 'add' && busy && (
              <p role="status" className="text-muted-foreground text-xs">
                正在连接，请在主机上核对上面的设备指纹并确认配对。
              </p>
            )}
            {approval && (
              <>
                <DeviceCheck device={approval.device} />
                <p className="text-muted-foreground text-xs">
                  {until(approval.expires)} 前有效
                  {current === 'grant' &&
                    !output &&
                    '。授权后可使用主机当前系统账户的文件、终端、Git 和 AI，查看项目对话并续聊。'}
                </p>
              </>
            )}
            {device && <DeviceCheck device={device} />}
            {current === 'approve' && !awaiting && <p className="text-sm">请求已结束</p>}
            {!expired && status.relayOnline && entry && output && (current === 'invite' || current === 'grant') && (
              <RemoteMobileQR entry={entry} link={output} fingerprint={fingerprint(status.self) ?? ''} />
            )}
            {expired ? (
              <p role="status" className="text-sm">
                {current === 'grant' ? '异地申请已过期，请在申请设备上重新生成并导入。' : '已过期或已撤销，请重新生成。'}
              </p>
            ) : (
              output &&
              current !== 'approve' && (
                <LinkOutput
                  value={output}
                  label={
                    current === 'grant'
                      ? '请将此授权带回申请设备'
                      : (current === 'invite' ? '配对链接 · ' : '异地申请 · ') +
                        until(current === 'invite' ? status.inviteExpires : status.requestExpires) +
                        ' 前有效'
                  }
                />
              )
            )}
            {feedback && (
              <p role="alert" className="text-destructive text-xs break-all">
                {feedback}
              </p>
            )}
            <DialogFooter>
              {(current === 'invite' || current === 'request') && !expired && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (issued) await RemoteService.cancelPair(current, issued.revision);
                      close();
                    })
                  }
                >
                  撤销
                </Button>
              )}
              {current === 'approve' && awaiting ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await RemoteService.decide(awaiting.device.id, false);
                      close();
                    })
                  }
                >
                  拒绝
                </Button>
              ) : (
                <Button size="sm" variant="outline" disabled={busy && current !== 'add'} onClick={close}>
                  {output || expired || current === 'approve' ? '关闭' : busy ? '取消等待' : '取消'}
                </Button>
              )}
              {((current === 'approve' && awaiting) ||
                current === 'add' ||
                (current === 'grant' && !output && !expired) ||
                destructive) && (
                <Button
                  size="sm"
                  variant={destructive ? 'destructive' : 'default'}
                  disabled={busy || ((current === 'add' || current === 'grant') && !link.trim())}
                  onClick={confirm}
                >
                  {busy && <LoaderCircle className="animate-spin" />}
                  {current === 'grant'
                    ? review
                      ? '确认授权'
                      : '查看申请'
                    : current === 'approve'
                      ? '允许连接'
                      : current === 'add'
                        ? '添加主机'
                        : titles[current]}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
