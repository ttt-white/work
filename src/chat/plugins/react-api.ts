import type { JSONValue, Listener, PanelAPI, RequestOptions, Setting } from '../../../packages/plugin-sdk/src/sdk';
import type { PluginRef } from '../../mygo';
import type { PageState } from './page-memory';
import { tracePlugin } from './debug-events';
import { callPanel, panelAction, panelAPIVersion } from './panel-host';

// Each React instance owns its methods and listeners. Nothing is assigned to
// window.work, even when several views of the same plugin are mounted.
export function createReactAPI(
  node: HTMLElement,
  scope: PluginRef,
  surface: 'leftSidebar' | 'panels',
  id: string,
  instance: string,
  methods: string[],
  extra: string[],
  signal: AbortSignal,
  state?: PageState,
  navigate?: (method: string, params: unknown) => unknown,
  chooseModel?: (
    node: HTMLElement,
    params: unknown,
    models: { agent: string; model: string }[],
    signal: AbortSignal,
  ) => Promise<unknown>,
) {
  const debug = JSON.stringify(scope);
  const listeners = new Map<string, Set<Listener<unknown>>>();
  const subscriptions = new Set<string>();
  const has = (method: string) =>
    !signal.aborted &&
    (methods.includes(method) ||
      extra.includes(method) ||
      (method === 'model.pick' && methods.includes('model.list')) ||
      ([
        'work.panes',
        'work.paneState',
        'work.navigate',
        'work.openTaskPane',
        'work.openChat',
        'work.closePage',
        'work.context',
        'work.openSession',
        'work.chooseProject',
      ].includes(method) &&
        methods.includes('plugin.request')));
  let inflight = 0;
  signal.addEventListener('abort', () => listeners.clear(), { once: true });
  async function call<T = unknown>(method: string, params?: JSONValue, options?: RequestOptions): Promise<T> {
    if (!has(method)) throw new Error('此插件接口不可用');
    if (!node.isConnected || node.closest('[inert]')) throw new Error('请在可见的插件页面中操作');
    if (inflight >= 32 || options?.signal?.aborted) throw new Error('插件请求已取消或过于频繁');
    const start = performance.now();
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = window.setTimeout(abort, method === 'plugin.request' ? 125000 : 30000);
    signal.addEventListener('abort', abort);
    options?.signal?.addEventListener('abort', abort);
    inflight++;
    try {
      if (
        navigate &&
        [
          'work.panes',
          'work.paneState',
          'work.navigate',
          'work.openTaskPane',
          'work.openChat',
          'work.closePage',
          'work.context',
          'work.openSession',
          'work.chooseProject',
        ].includes(method)
      )
        return (await navigate(method, params)) as T;
      if (method === 'model.pick' && chooseModel) {
        const models = await call<{ agent: string; model: string }[]>('model.list');
        return (await chooseModel(node, params, models, controller.signal)) as T;
      }
      const result = extra.includes(method)
        ? panelAction(node, scope, id, method, params)
        : await callPanel(scope, surface, instance, method, params, controller.signal);
      tracePlugin(debug, '调用', method, performance.now() - start);
      return result as T;
    } catch (error) {
      tracePlugin(debug, '错误', method, performance.now() - start);
      throw error;
    } finally {
      inflight--;
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      options?.signal?.removeEventListener('abort', abort);
    }
  }
  function on(name: string, listener: Listener<unknown>) {
    if (signal.aborted) throw new Error('插件页面已关闭');
    const rows = listeners.get(name) ?? new Set();
    rows.add(listener);
    listeners.set(name, rows);
    if (['workspace.changed', 'agent.status.changed', 'editor.typography.changed'].includes(name) && !subscriptions.has(name)) {
      subscriptions.add(name);
      void call('events.subscribe', { event: name }).catch(() => subscriptions.delete(name));
    }
    return { dispose: () => rows.delete(listener) };
  }
  function emit(name: string, payload?: unknown) {
    for (const listener of listeners.get(name) ?? []) {
      void Promise.resolve()
        .then(() => {
          if (!signal.aborted && listeners.get(name)?.has(listener)) return listener(payload);
        })
        .catch(() => tracePlugin(debug, '错误', name));
    }
  }
  const work: PanelAPI = {
    api: panelAPIVersion,
    get visible() {
      return !signal.aborted && node.isConnected && !node.closest('[inert]');
    },
    ...(state && {
      pageState: {
        get: () => (signal.aborted ? null : state.get()),
        set(value: JSONValue) {
          if (!signal.aborted) state.set(value);
        },
      },
    }),
    locale: 'zh-CN',
    surface: surface === 'leftSidebar' ? 'page' : 'panel',
    host: { has, call: call as PanelAPI['host']['call'] },
    on: on as PanelAPI['on'],
    plugin: {
      request: async (name, input, options) =>
        (await call<{ output: unknown }>('plugin.request', input === undefined ? { name } : { name, input }, options)).output,
      on: (name, listener) => on('post:' + name, listener),
    },
    storage: {
      get: async (key) => (await call<{ value: JSONValue }>('storage.get', { key })).value,
      keys: async () => (await call<{ keys: string[] }>('storage.keys')).keys,
      set: async (key, value) => {
        await call('storage.set', { key, value });
      },
      delete: async (key) => {
        await call('storage.delete', { key });
      },
      onDidChange: (fn) => on('storage.changed', fn as Listener<unknown>),
    },
    settings: {
      get: (async (key?: string) => {
        const { settings } = await call<{ settings: Record<string, Setting | null> }>('settings.get');
        return key === undefined ? settings : settings[key];
      }) as PanelAPI['settings']['get'],
      set: async (key, value) => {
        await call('settings.set', { key, value });
      },
      onDidChange: (fn) => on('settings.changed', fn as Listener<unknown>),
    },
  };
  return {
    work,
    emit,
    updateMethods(next: string[]) {
      if (extra === next) return;
      extra = next;
      emit('host.methodsChanged');
    },
  };
}
