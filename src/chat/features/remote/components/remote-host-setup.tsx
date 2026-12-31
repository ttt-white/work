import { useState } from 'react';
import { Check, Copy, LoaderCircle } from 'lucide-react';
import { RemoteService, type HostSetup, type Settings } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/chat/ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/chat/ui/field';
import { Input } from '@/chat/ui/input';
import { SelectField } from '@/chat/ui/select';
import { Textarea } from '@/chat/ui/textarea';
import { cn } from '@/lib/class-names';
import { settingsForSave } from '../lib/connection-settings';

const modes = [
  { value: 'auto', label: '自动选择（局域网 + 中继）' },
  { value: 'relay', label: '仅中继' },
  { value: 'lan', label: '仅局域网' },
];
const explain = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function RemoteHostSetup({
  close,
  refresh,
  initial,
  requestRevision,
}: {
  close: () => void;
  refresh: () => Promise<void>;
  initial: Settings;
  requestRevision: number;
}) {
  const [settings, setSettings] = useState<Settings>({ ...initial, name: 'Windows 主机', enabled: true, mode: 'auto' });
  const [prepared, setPrepared] = useState<HostSetup>();
  const setup = prepared?.revision === requestRevision ? prepared : undefined;
  const [grant, setGrant] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const feedback = prepared && !setup ? '异地申请已过期、已撤销或已被替换，请重新生成安装命令。' : error;
  const step = !setup ? 0 : grant.trim() ? 2 : 1;
  const edit = (next: Partial<Settings>) => setSettings({ ...settings, ...next });
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto" aria-busy={busy}>
        <DialogHeader>
          <DialogTitle>Windows 无界面主机</DialogTitle>
          <DialogDescription>
            Windows 10 1809+ / Windows 11 x64，仅安装后台主机。文件、Git、终端和 AI 在 Windows 当前账户下运行。
          </DialogDescription>
        </DialogHeader>
        <ol aria-label="连接步骤" className="grid grid-cols-3 gap-2 border-b border-(--work-divider) pb-4">
          {['配置主机', '安装并授权', '完成连接'].map((title, index) => (
            <li
              key={title}
              aria-current={step === index ? 'step' : undefined}
              className={cn(
                'flex min-w-0 flex-wrap items-center gap-2 text-xs',
                step === index ? 'text-foreground font-medium' : 'text-muted-foreground',
              )}
            >
              <span
                className={cn(
                  'inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[0.6875rem] tabular-nums',
                  step === index ? 'bg-primary text-primary-foreground' : 'bg-muted',
                )}
                aria-hidden
              >
                {index + 1}
              </span>
              <span>{title}</span>
            </li>
          ))}
        </ol>
        {!setup ? (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="host-setup-name">主机名称</FieldLabel>
              <Input
                id="host-setup-name"
                value={settings.name}
                disabled={busy}
                maxLength={64}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="host-setup-mode">连接方式</FieldLabel>
              <SelectField
                id="host-setup-mode"
                value={settings.mode}
                options={modes}
                label="连接方式"
                disabled={busy}
                change={(mode) => edit({ mode })}
              />
            </Field>
            {settings.mode !== 'lan' && (
              <>
                <Field>
                  <FieldLabel htmlFor="host-setup-relay">中继地址</FieldLabel>
                  <Input
                    id="host-setup-relay"
                    value={settings.relay}
                    placeholder="relay.example.com:443"
                    disabled={busy}
                    onChange={(e) => edit({ relay: e.target.value })}
                  />
                  <FieldDescription>沿用现有 work-relay。中继密钥稍后只在 Windows 终端隐藏输入。</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="host-setup-pin">服务器证书 SHA-256 指纹</FieldLabel>
                  <Input
                    id="host-setup-pin"
                    value={settings.pin}
                    disabled={busy}
                    onChange={(e) => edit({ pin: e.target.value })}
                  />
                  <FieldDescription>自签名证书需核实指纹；系统信任的证书可留空。</FieldDescription>
                </Field>
              </>
            )}
            {settings.mode !== 'relay' && (
              <Field>
                <FieldLabel htmlFor="host-setup-port">局域网端口</FieldLabel>
                <Input
                  id="host-setup-port"
                  type="number"
                  min={1024}
                  max={65535}
                  value={settings.port}
                  disabled={busy}
                  onChange={(e) => edit({ port: Number(e.target.value) })}
                />
              </Field>
            )}
          </FieldGroup>
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-muted-foreground text-sm">
              1. 复制到 Windows 的普通 PowerShell 执行。下载包 v{setup.version}（{(setup.size / 1_000_000).toFixed(1)}{' '}
              MB）会先校验，再安装并配置登录自启。
            </p>
            <Field>
              <FieldLabel htmlFor="host-install-command">PowerShell 安装命令</FieldLabel>
              <Textarea
                id="host-install-command"
                value={setup.command}
                readOnly
                variant="code"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void run(async () => {
                    await navigator.clipboard.writeText(setup.command);
                    setCopied(true);
                  })
                }
              >
                {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
                {copied ? '已复制' : '复制安装命令'}
              </Button>
            </Field>
            <div className="flex flex-col gap-1 text-sm">
              <p>2. 在 Windows 核对申请设备「{setup.device.name}」及指纹后输入 yes：</p>
              <code className="bg-muted rounded-lg px-3 py-2 font-mono text-sm wrap-anywhere select-text">
                {setup.device.id.slice(0, 20).match(/.{4}/g)?.join(' ').toUpperCase()}
              </code>
              <p className="text-muted-foreground">
                请于 {new Date(setup.expires * 1000).toLocaleString()}{' '}
                前完成首次连接。关闭此向导会保留申请；重新生成申请会使旧授权失效。
              </p>
            </div>
            <Field>
              <FieldLabel htmlFor="host-setup-grant">3. 粘贴 Windows 返回的授权链接</FieldLabel>
              <Textarea
                id="host-setup-grant"
                value={grant}
                onChange={(e) => setGrant(e.target.value)}
                disabled={busy}
                placeholder="work://…"
              />
            </Field>
            <p className="text-muted-foreground text-xs">
              完成后可关闭 PowerShell；锁屏仍可连接。注销、休眠或关机会离线。Git 与 AI CLI 使用 Windows
              已有安装，停止或重启主机会结束其终端和 AI 进程。
            </p>
          </div>
        )}
        {feedback && (
          <p role="alert" className="text-destructive text-sm">
            {feedback}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            关闭
          </Button>
          {setup ? (
            <Button
              disabled={busy || !grant.trim()}
              onClick={() =>
                void run(async () => {
                  await RemoteService.pair(settings.name, grant.trim());
                  await refresh();
                  close();
                })
              }
            >
              {busy && <LoaderCircle data-icon="inline-start" className="animate-spin" />}完成连接
            </Button>
          ) : (
            <Button
              disabled={busy || !settings.name.trim()}
              onClick={() =>
                void run(async () => {
                  setPrepared(undefined);
                  setGrant('');
                  setCopied(false);
                  const next = await RemoteService.prepareHostSetup(settingsForSave(settings, initial));
                  // The request is already active even if the user closes here.
                  await refresh();
                  setPrepared(next);
                })
              }
            >
              {busy && <LoaderCircle data-icon="inline-start" className="animate-spin" />}生成安装命令
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
