import { PluginService, type PluginRef, type PluginSnapshot } from '../../../mygo';
import { getPlugins, subscribePlugins } from '../client';
import { panelFrame, pluginRef, resolvePluginPage, type Extension, type PluginPageTarget } from '../model';

export function pageKey({ scope, panel }: PluginPageTarget) {
  return JSON.stringify([scope.project, scope.identity, scope.epoch, scope.key, scope.hash, panel]);
}

// Only a single pending hover and a single short-lived text asset per window.
// A hover never opens a port, asks for permission or runs plugin code.
type Prepared = {
  key: string;
  snapshot: PluginSnapshot;
  request: AbortController;
  timer: number;
  text?: Promise<string | undefined>;
  unsubscribe: () => void;
};
let pending: Prepared | undefined;
const mounted = new Set<string>();
export function trackPage(key: string) {
  mounted.add(key);
  return () => {
    mounted.delete(key);
  };
}
function clear(entry: Prepared, cancel = true) {
  if (entry !== pending) return;
  pending = undefined;
  clearTimeout(entry.timer);
  entry.unsubscribe();
  if (cancel) entry.request.abort();
}

export function preparePageAsset({ manifest, item }: Extension, trigger: HTMLElement) {
  const snapshot = getPlugins();
  if (
    !snapshot ||
    ['react', 'native'].includes(panelFrame(item, true)) ||
    manifest.main ||
    manifest.capabilities.includes('worklog:manage')
  )
    return;
  const scope = pluginRef(snapshot, manifest);
  const target = { scope, panel: item.id };
  const key = pageKey(target);
  if (mounted.has(key) || !resolvePluginPage(snapshot, target)) return;
  if (pending?.key === key && pending.text) return;
  if (pending) clear(pending);
  const entry: Prepared = {
    key,
    snapshot,
    request: new AbortController(),
    unsubscribe: subscribePlugins(() => {
      if (getPlugins() !== snapshot) clear(entry);
    }),
    timer: window.setTimeout(() => {
      if (!trigger.isConnected || !trigger.matches(':hover,:focus') || mounted.has(key) || document.hidden) return clear(entry);
      entry.timer = window.setTimeout(() => clear(entry), 10000);
      entry.text = Promise.resolve()
        .then(() => PluginService.asset.with({ signal: entry.request.signal })(scope.key, scope.hash, 'leftSidebar', item.id))
        .then((data) => {
          if (data.length > 2 << 20) clear(entry, false);
          return data;
        })
        .catch(() => {
          clear(entry);
          return undefined;
        });
    }, 80),
  };
  pending = entry;
}

export async function panelAsset(scope: PluginRef, surface: string, id: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const entry = pending;
  if (surface === 'leftSidebar' && entry?.key === pageKey({ scope, panel: id })) {
    clear(entry, false);
    if (entry.text && entry.snapshot === getPlugins()) {
      const cancel = () => entry.request.abort();
      signal.addEventListener('abort', cancel, { once: true });
      const result = await entry.text;
      signal.removeEventListener('abort', cancel);
      signal.throwIfAborted();
      const live = getPlugins();
      if (result !== undefined && entry.snapshot === live) return result;
      if (!resolvePluginPage(live, { scope, panel: id })) throw new Error('插件或项目已变化，请重新打开');
    }
  }
  return PluginService.asset.with({ signal })(scope.key, scope.hash, surface, id);
}
