import { ShieldCheck } from 'lucide-react';
import * as React from 'react';
import { memo, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import * as ReactDOM from 'react-dom';
import * as jsxRuntime from 'react/jsx-runtime';
import type { ReactPanelProps } from '../../../packages/plugin-sdk/src/sdk';
import { PluginService, type PluginRef, type PluginSnapshot } from '../../mygo';
import { useShellFields } from '../store';
import { Button } from '../ui/button';
import { usePluginAppearance } from './appearance';
import { getPlugins, pluginError, refreshPlugins, usePlugins } from './client';
import { tracePlugin } from './debug-events';
import { featureEnabled, trustsReact, type Extension } from './model';
import { usePageRetention, type PageLifecycle } from './page-lifecycle';
import { designTokens, subscribePanel, usePanelEvents, usePanelMethods } from './panel-host';
import { createReactAPI } from './react-api';
import { useApproval } from './review';

type Props = {
  scope: PluginRef;
  extension: Extension;
  page: boolean;
  lifecycle?: PageLifecycle | undefined;
  previewTheme?: string | undefined;
};

type PanelModule = { Component?: React.ComponentType<ReactPanelProps>; css?: string } | undefined;
type View = { root: HTMLElement; api: ReturnType<typeof createReactAPI>; Component: React.ComponentType<ReactPanelProps> };

function currentInstall(snapshot: PluginSnapshot | null, scope: PluginRef, surface: string, id: string) {
  if (snapshot?.project !== scope.project || snapshot.identity !== scope.identity || snapshot.epoch !== scope.epoch) return;
  return snapshot.installed.find(
    (i) =>
      i.enabled &&
      i.current.manifest.key === scope.key &&
      i.current.manifest.hash === scope.hash &&
      !i.current.manifest.problems.length &&
      featureEnabled(i, surface, id),
  );
}

export default function ReactPanel(props: Props) {
  const {
    scope,
    extension: { manifest, item },
    page,
  } = props;
  const { snapshot } = usePlugins();
  const surface = page ? 'leftSidebar' : 'panels';
  const install = currentInstall(snapshot, scope, surface, item.id);
  const { approve, dialog } = useApproval();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  if (!install) return null;
  if (trustsReact(install)) return <TrustedView {...props} />;
  async function review() {
    setBusy(true);
    fail('');
    try {
      const request = await approve(manifest, scope, { kind: 'react', surface, command: item.id });
      if (!request) return;
      await PluginService.trustReact(request.id);
      await refreshPlugins();
    } catch (e) {
      fail(pluginError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex min-h-0 flex-1 overflow-auto p-5" data-react-consent="">
      {dialog}
      <section className="m-auto max-w-md space-y-3 text-sm leading-6 wrap-anywhere">
        <ShieldCheck className="text-primary size-7" />
        <h2 className="text-base font-semibold">审查「{manifest.name}」的 React 界面</h2>
        <p className="text-muted-foreground">
          此界面将在 Work 主窗口中运行，可以访问工作台和本机接口。仅当你完全信任此版本的代码时才应加载。
        </p>
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        <Button disabled={busy} onClick={() => void review()}>
          审查 React 界面
        </Button>
      </section>
    </div>
  );
}

// Full host code, never the iframe path. The SDK defers plugin initialization
// until we supply this instance's React bindings after the final scope check.
async function loadFactory(source: string) {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    const module = await import(/* @vite-ignore */ url);
    if (typeof module.default !== 'function') throw new Error('React 入口无效，请使用插件公共包构建');
    return module.default as (runtime: {
      React: typeof React;
      ReactDOM: typeof ReactDOM;
      jsxRuntime: typeof jsxRuntime;
    }) => PanelModule;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function TrustedView({ scope, extension, page, lifecycle, previewTheme }: Props) {
  const { key, hash, project, epoch, identity } = scope;
  const id = extension.item.id;
  const surface = page ? 'leftSidebar' : 'panels';
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>();
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  const visible = usePageRetention(lifecycle, !!view && !error);
  const extra = usePanelMethods(extension, page);
  const initialMethods = useEffectEvent(() => extra);
  const emit = usePanelEvents(visible, (event, payload) => view?.api.emit(event, payload));
  const { shell } = useShellFields('theme');
  const { theme } = usePluginAppearance();
  useLayoutEffect(() => {
    view?.api.updateMethods(extra);
  }, [view, extra]);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node || !view) return;
    const { colorScheme, tokens } = designTokens(previewTheme);
    node.style.colorScheme = colorScheme;
    view.root.setAttribute('class', colorScheme);
    for (const [key, value] of Object.entries(tokens)) node.style.setProperty(key, value);
    view.api.emit('theme', { colorScheme });
    return () => {
      for (const key of Object.keys(tokens)) node.style.removeProperty(key);
    };
  }, [view, previewTheme, shell.theme, theme]);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const current = { key, hash, project, identity, epoch };
    const debug = JSON.stringify(current);
    const began = performance.now();
    const instance = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => stop('React 界面加载超时'), 15000);
    let off: (() => void) | undefined;
    function stop(message?: string) {
      if (ctrl.signal.aborted) return;
      clearTimeout(timer);
      ctrl.abort();
      off?.();
      void PluginService.detachFrame(instance).catch(() => {});
      if (message) {
        tracePlugin(debug, '错误', 'react', performance.now() - began);
        fail(message);
      }
    }
    function check() {
      const install = currentInstall(getPlugins(), current, surface, id);
      if (ctrl.signal.aborted || !node?.isConnected || node.closest('main[inert]') || !install || !trustsReact(install))
        throw new Error('插件、授权或项目已变化，请重新打开');
    }
    async function load(node: HTMLElement) {
      const { source, methods } = await PluginService.reactPanel.with({ signal: ctrl.signal })(current, surface, id, instance);
      if (ctrl.signal.aborted) {
        void PluginService.detachFrame(instance).catch(() => {});
        return;
      }
      check();
      const create = await loadFactory(source);
      check();
      const shadow = node.shadowRoot ?? node.attachShadow({ mode: 'open' });
      const root = document.createElement('div');
      root.dataset['workReactRoot'] = '';
      // Default body portals must stay styled and hidden with their panel.
      const createPortal: typeof ReactDOM.createPortal = (children, container, key) =>
        ReactDOM.createPortal(children, container === document.body ? root : container, key);
      const result = create({ React, ReactDOM: { ...ReactDOM, createPortal }, jsxRuntime });
      if (!result?.Component) throw new Error('React 入口必须默认导出一个组件');
      const style = document.createElement('style');
      style.textContent = result.css ?? '';
      shadow.replaceChildren(style, root);
      const api = createReactAPI(node, current, surface, id, instance, methods, initialMethods(), ctrl.signal);
      off = subscribePanel(current, id, instance, (event, payload) => emit(event, payload));
      clearTimeout(timer);
      tracePlugin(debug, '加载', 'react', performance.now() - began);
      setView({ root, api, Component: memo(result.Component) });
    }
    void load(node).catch((e) => stop(pluginError(e) || 'React 界面加载失败'));
    return () => stop();
  }, [key, hash, project, identity, epoch, surface, id, attempt, emit]);
  const loading = (
    <p role="status" className="text-muted-foreground m-auto p-4 text-xs">
      正在加载 React 界面…
    </p>
  );
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-plugin-surface={surface} data-plugin-renderer="react">
      {error ? (
        <div className="m-auto space-y-3 p-4 text-sm wrap-anywhere" role="alert">
          <p className="text-destructive">{error}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              fail('');
              retry((n) => n + 1);
            }}
          >
            重试
          </Button>
        </div>
      ) : (
        !view && loading
      )}
      <div className="scrollbar-sleek min-h-0 w-full flex-1 overflow-auto overscroll-contain" hidden={!view} ref={host} />
      {view &&
        ReactDOM.createPortal(
          <Suspense fallback={loading}>
            <view.Component work={view.api.work} visible={visible} />
          </Suspense>,
          view.root,
        )}
    </div>
  );
}
