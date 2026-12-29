import { useCallback, useEffect, useRef, useState } from 'react';
import { AppWindow, Check, Search, ShieldCheck } from 'lucide-react';
import { PluginService, type Manifest, type PluginRef } from '../../mygo';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { activePlugins, hasGrant } from './model';
import { usePlugins } from './client';

// Supplied by Go only. Do not post this object, the ticket, or the unselected
// applications back to the opaque-origin sandbox.
type Review = { ticket: string } & (
  | { review: 'select'; choices: { id: string; name: string }[] }
  | { review: 'run'; app: string; window: string; version: number; modified: boolean; steps: string[] }
);
type Pending = { data: Review; finish: (choice?: string) => void };
function DesktopReview({
  pending: { data, finish },
  manifest,
  scope,
}: {
  pending: Pending;
  manifest: Manifest;
  scope: PluginRef;
}) {
  const [query, filter] = useState('');
  const [picked, select] = useState('');
  const choices =
    data.review === 'select' ? data.choices.filter((c) => c.name.toLowerCase().includes(query.toLowerCase().trim())) : [];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish();
      }}
    >
      <DialogContent
        className="plugin-security-chrome scrollbar-sleek max-h-[90dvh] max-w-lg gap-4 overflow-y-auto"
        data-plugin-review={'desktop.' + data.review}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6 text-base font-semibold">
            <ShieldCheck className="size-4" />
            {data.review === 'select' ? '选择测试应用' : '允许 Work 操作这个窗口？'}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs leading-5 wrap-anywhere">
            {manifest.name} · {manifest.key} · {manifest.version}
            <br />
            {scope.project}
          </DialogDescription>
        </DialogHeader>
        {data.review === 'select' ? (
          <>
            <div className="relative">
              <Search className="text-muted-foreground absolute top-2.5 left-2.5 size-4" aria-hidden />
              <Input
                aria-label="搜索运行中的应用"
                className="pl-9"
                placeholder="搜索运行中的应用"
                value={query}
                onChange={(e) => {
                  filter(e.target.value);
                  select('');
                }}
              />
            </div>
            <div className="scrollbar-sleek max-h-[40dvh] space-y-1 overflow-y-auto">
              {choices.map((c) => (
                <Button
                  key={c.id}
                  variant={picked === c.id ? 'secondary' : 'ghost'}
                  className="h-auto w-full justify-start gap-2 py-2 text-left whitespace-normal"
                  aria-pressed={picked === c.id}
                  onClick={() => select(c.id)}
                >
                  <AppWindow className="size-4" />
                  <span className="min-w-0 flex-1 wrap-anywhere">{c.name}</span>
                  {picked === c.id && <Check className="size-4" />}
                </Button>
              ))}
              {!choices.length && <p className="text-muted-foreground p-4 text-center text-xs">没有匹配的应用</p>}
            </div>
            <p className="text-muted-foreground text-xs leading-5">
              仅向插件提供选中的应用。点击读取后，插件可以看到当前窗口的标题、控件名称和静态文字。
            </p>
          </>
        ) : (
          <>
            <div className="space-y-1 text-sm wrap-anywhere">
              <p className="font-semibold">
                <bdi>{data.app}</bdi>
              </p>
              <p>
                <bdi>{data.window || '未命名窗口'}</bdi>
              </p>
            </div>
            <div className="bg-muted scrollbar-sleek max-h-[40dvh] space-y-2 overflow-y-auto rounded-lg p-3 text-sm leading-6 wrap-anywhere">
              <p className="text-muted-foreground text-xs">
                {data.version ? '方案版本 ' + data.version : '本次草稿'}
                {data.modified && ' · 含未保存修改'} · 共 {data.steps.length} 步
              </p>
              {data.steps.map((step, i) => (
                <p key={i}>
                  <bdi>{step}</bdi>
                </p>
              ))}
            </div>
            <p className="text-status-warning-text text-xs leading-5">
              填写会覆盖内容，点击可能提交数据。复测会从头执行，停止不会撤销已完成的操作。仅本次有效，不采集截图或视频。
            </p>
          </>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => finish()}>
            取消
          </Button>
          <Button size="sm" disabled={data.review === 'select' && !picked} onClick={() => finish(picked)}>
            {data.review === 'select' ? '选择此应用' : '确认执行一次'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function useDesktopGrant(scope: PluginRef) {
  const { snapshot } = usePlugins();
  const install = activePlugins(snapshot).find(
    (i) => i.current.manifest.key === scope.key && i.current.manifest.hash === scope.hash,
  );
  const granted =
    !!install &&
    snapshot?.epoch === scope.epoch &&
    snapshot.identity === scope.identity &&
    hasGrant(install, scope, 'testing:desktop');
  return granted;
}
export function useDesktopReview(visible: boolean, scope: PluginRef, manifest: Manifest) {
  const [pending, setPending] = useState<Pending>();
  const active = useRef<Pending | undefined>(undefined);
  const granted = useDesktopGrant(scope);
  const dismiss = useCallback(() => active.current?.finish(), []);
  useEffect(() => () => dismiss(), [dismiss]);
  useEffect(() => {
    if (!pending) return;
    if (!visible || !granted) dismiss();
    const timer = window.setTimeout(dismiss, 90000);
    return () => window.clearTimeout(timer);
  }, [visible, pending, granted, dismiss]);
  const review = useCallback(async (nonce: string, value: unknown, current: () => boolean) => {
    const data = value as Review;
    if (!data?.ticket || (data.review !== 'select' && data.review !== 'run') || active.current || !current())
      throw Error('本机测试审阅已失效');
    const choice = await new Promise<string | undefined>((resolve) => {
      const request: Pending = {
        data,
        finish: (answer) => {
          if (active.current !== request) return;
          active.current = undefined;
          setPending(undefined);
          resolve(answer);
        },
      };
      active.current = request;
      setPending(request);
    });
    const ok = choice !== undefined && current() && !document.hidden;
    return JSON.parse(await PluginService.resolveDesktopReview(nonce, data.ticket, ok ? choice : '', ok)) as unknown;
  }, []);
  return {
    review,
    dismiss,
    dialog: pending && <DesktopReview key={pending.data.ticket} pending={pending} manifest={manifest} scope={scope} />,
  };
}
