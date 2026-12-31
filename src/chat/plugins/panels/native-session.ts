import type { PluginNativeRect, PluginRef, PluginService, PluginSignal } from '../../../mygo.ts';

type NativeHost = {
  [K in 'nativeOpen' | 'nativeLayout' | 'nativeClose']: (
    ...args: Parameters<(typeof PluginService)[K]>
  ) => ReturnType<(typeof PluginService)[K]>;
};

// A window owns one visible page. In particular, a late Open from the old page
// must finish hiding before its replacement can reattach the same process.
let pending = Promise.resolve();
function serialize(operation: () => Promise<void>) {
  const next = pending.then(operation);
  pending = next.catch(() => {});
  return next;
}

export function nativeSession(host: NativeHost, scope: PluginRef, panel: string, report: (reason: string) => void) {
  const instance = 'leftSidebar:' + panel;
  let id = '';
  let attached = true;
  let stopped = false;
  let closing = false;
  let visible = false;
  let last: PluginNativeRect | null = null;
  let target: PluginNativeRect | null = null;
  let queued = false;
  let focus = false;
  function update(reason: string) {
    if (attached && !closing) report(reason);
  }
  // Events may overtake Open's reply, especially when the child exits during startup.
  const early = new Map<string, string>();
  function fail(reason: string) {
    stopped = true;
    visible = false;
    update(reason);
  }
  function signal(event: PluginSignal) {
    if (event.type !== 'native' || event.key !== scope.key || event.hash !== scope.hash || event.instance !== instance) return;
    const data = JSON.parse(event.data) as { id: string; kind: string; message: string };
    if (!['ended', 'crashed', 'closed'].includes(data.kind)) return;
    const reason = data.message || (data.kind === 'crashed' ? '原生程序意外退出' : '会话已结束');
    if (!id) early.set(data.id, reason);
    else if (id === data.id) fail(reason);
  }
  function layout(rect: PluginNativeRect | null, requestFocus = false) {
    target = rect;
    focus = requestFocus || focus;
    if (queued) return;
    queued = true;
    return serialize(async () => {
      queued = false;
      if (closing) return;
      const frame = attached && !stopped ? target : null;
      const takeFocus = focus || !visible;
      focus = false;
      if (!frame) {
        if (id && visible && last) await host.nativeLayout(id, last, false, false);
        visible = false;
        return;
      }
      if (!id) {
        const result = await host.nativeOpen(scope, panel, instance, frame);
        id = result.id;
        const reason = result.reason || early.get(id);
        early.clear();
        if (reason) return fail(reason);
        update('');
      } else {
        await host.nativeLayout(id, frame, true, takeFocus);
      }
      last = frame;
      visible = true;
    }).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
  }
  function close() {
    closing = true;
    return serialize(async () => {
      if (id) await host.nativeClose(id);
      id = '';
      stopped = true;
      visible = false;
    }).catch((error: unknown) => {
      closing = false;
      throw error;
    });
  }
  return {
    layout,
    signal,
    close,
    needsConfirmation: () => !stopped && !closing,
    detach() {
      attached = false;
      return layout(null);
    },
  };
}
