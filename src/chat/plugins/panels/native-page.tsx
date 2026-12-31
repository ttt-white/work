import { Play } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { events, PluginService, type PluginRef } from '../../../mygo';
import { useShellActions } from '../../store';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '../../ui/dialog';
import { PanelLoading } from '../../ui/panel-loading';
import { pluginError, usePlugins } from '../client';
import { observeNativeGeometry } from './native-geometry';
import { nativeSession } from './native-session';
import type { PanelRenderProps } from './panel-loader';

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
  return <NativeViewport scope={scope} panel={extension.item.id} name={extension.manifest.name} />;
}
