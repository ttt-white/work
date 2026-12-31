import { Play, ShieldCheck } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { events, PluginService, type PluginInstall, type PluginRef } from '../../../mygo';
import { useShellActions } from '../../store';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../../ui/dialog';
import { PanelLoading } from '../../ui/panel-loading';
import { pluginError, refreshPlugins, usePlugins } from '../client';
import { hasAuthorization, sourceName, trustsNative } from '../model';
import { observeNativeGeometry } from './native-geometry';
import { nativeSession } from './native-session';
import type { PanelRenderProps } from './panel-loader';

function NativeConsent({ scope, install }: { scope: PluginRef; install: PluginInstall }) {
  const { manifest, source } = install.current;
  const actions = useShellActions();
  const [workspace, allowWorkspace] = useState(hasAuthorization(install, 'workspace:read'));
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  async function grant() {
    setBusy(true);
    fail('');
    try {
      if (manifest.capabilities.includes('workspace:read') && workspace !== hasAuthorization(install, 'workspace:read')) {
        await PluginService.grant(scope, 'workspace:read', workspace);
      }
      await PluginService.grant(scope, 'native:view', true);
      await refreshPlugins();
    } catch (cause) {
      fail(pluginError(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex min-h-0 flex-1 overflow-auto p-5" data-plugin-review="native">
      <section className="plugin-security-chrome m-auto max-w-md space-y-4 text-sm leading-6">
        <ShieldCheck className="text-primary size-8" />
        <h2 className="text-lg font-semibold wrap-anywhere">允许运行「{manifest.name}」？</h2>
        <p>这个原生程序将以你的系统账户运行，可以读写本机文件、执行命令。请确认你信任它的来源。</p>
        <div className="text-muted-foreground space-y-1 text-xs leading-5 break-all select-text">
          <p>
            {manifest.key} · {manifest.version} · {sourceName(source)}
          </p>
          <p>{source.url || source.path}</p>
          <p>内容哈希：{manifest.hash}</p>
        </div>
        {manifest.capabilities.includes('workspace:read') && (
          <label className="flex items-start gap-3">
            <Checkbox
              className="mt-0.5"
              checked={workspace}
              disabled={busy}
              onCheckedChange={(value) => allowWorkspace(value === true)}
            />
            <span>允许 Work 提供当前及以后加入的项目目录。未勾选时从用户主目录启动。</span>
          </label>
        )}
        <p className="text-muted-foreground text-xs leading-5">授权仅适用于此插件包，可在插件详情的「权限」中撤销。</p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button disabled={busy} variant="outline" onClick={() => actions.closePluginPage()}>
            取消
          </Button>
          <Button disabled={busy} onClick={() => void grant()}>
            信任并运行
          </Button>
        </div>
      </section>
    </div>
  );
}

function NativeViewport({ scope, panel, name }: { scope: PluginRef; panel: string; name: string }) {
  const actions = useShellActions();
  const area = useRef<HTMLDivElement>(null);
  const session = useRef<ReturnType<typeof nativeSession> | null>(null);
  const [reason, report] = useState<string | null>(null);
  const [attempt, restart] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirming, confirm] = useState(false);
  const pending = useRef<((allow: boolean) => void) | null>(null);
  useLayoutEffect(() => {
    const current = nativeSession(PluginService, scope, panel, report);
    session.current = current;
    const off = events.pluginSignaled.on(current.signal);
    const disconnect = observeNativeGeometry(area.current!, (rect, focus) => void current.layout(rect, focus));
    const unguard = actions.guardPluginPageClose(async () => {
      if (pending.current) return false;
      if (current.needsConfirmation()) {
        const allowed = await new Promise<boolean>((resolve) => {
          pending.current = resolve;
          confirm(true);
        });
        if (!allowed || current !== session.current) return false;
      }
      try {
        await current.close();
        return true;
      } catch (error) {
        actions.notifyToast(pluginError(error));
        return false;
      } finally {
        confirm(false);
        pending.current = null;
      }
    });
    return () => {
      unguard();
      disconnect();
      off();
      pending.current?.(false);
      pending.current = null;
      session.current = null;
      void current.detach();
    };
  }, [actions, scope, panel, attempt]);
  function cancel() {
    pending.current?.(false);
    pending.current = null;
    confirm(false);
  }
  async function retry() {
    setBusy(true);
    try {
      await session.current?.close();
      report(null);
      restart((value) => value + 1);
    } catch (error) {
      report(pluginError(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div ref={area} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none" data-native-plugin-view="" tabIndex={-1}>
      {reason === null && <PanelLoading label={name} />}
      {reason && (
        <div className="m-auto max-w-md space-y-3 p-5 text-center text-sm">
          <p role="status" className="text-muted-foreground wrap-anywhere">
            {name} · {reason}
          </p>
          <Button size="sm" disabled={busy} variant="outline" onClick={() => void retry()}>
            <Play />
            重新启动
          </Button>
        </div>
      )}
      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <DialogContent className="max-w-sm" showClose={false}>
          <DialogTitle>关闭「{name}」？</DialogTitle>
          <DialogDescription>此页面的所有会话和运行中的任务都将结束。切换到其他页面可以保留会话。</DialogDescription>
          <DialogFooter>
            <Button variant="outline" onClick={cancel}>
              取消
            </Button>
            <Button variant="destructive" onClick={() => pending.current?.(true)}>
              结束会话并关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function NativePage({ scope, extension, lifecycle, page }: PanelRenderProps) {
  const { snapshot } = usePlugins();
  const install = snapshot?.installed.find(
    ({ current: { manifest } }) => manifest.key === scope.key && manifest.hash === scope.hash,
  );
  if (!page || !lifecycle?.visible || !install?.enabled || install.current.manifest.execution !== 'trusted-native') return null;
  if (!trustsNative(install)) return <NativeConsent scope={scope} install={install} />;
  return <NativeViewport scope={scope} panel={extension.item.id} name={extension.manifest.name} />;
}
