import * as WorkFocusScope from '@radix-ui/react-focus-scope';
import * as WorkDismissableLayer from '@radix-ui/react-dismissable-layer';
import type { WorkUI, WorkWorkspaceChatInput, ExecutionTaskBinding } from '../../../../packages/plugin-sdk/src/sdk';
import { pluginUI } from '../chat/controlled-chat';
import { usePluginModelPicker } from '../chat/model-picker';
import { ShieldCheck } from 'lucide-react';
import * as React from 'react';
import { memo, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import * as ReactDOM from 'react-dom';
import * as jsxRuntime from 'react/jsx-runtime';
import type { ReactPanelProps } from '../../../../packages/plugin-sdk/src/sdk';
import { PluginService, type PluginRef, type PluginSnapshot } from '../../../mygo';
import { useShellFields } from '../../store';
import { Button } from '../../ui/button';
import { usePluginAppearance } from '../appearance/appearance';
import { getPlugins, pluginError, refreshPlugins, usePlugins } from '../client';
import { tracePlugin } from './debug-events';
import { featureEnabled, hasGrant, trustsReact } from '../model';
import { usePageRetention, usePageScroll } from './page-lifecycle';
import { callPanel, designTokens, subscribePanel, usePanelEvents, usePanelMethods } from './panel-host';
import { createReactAPI } from './react-api';
import { PanelFilePreview, PreviewVisible, useFilePreview } from './use-file-preview';
import { useApproval } from '../workspace/review';
import type { PanelRenderProps as Props } from './panel-loader';

type PanelModule = { Component?: React.ComponentType<ReactPanelProps>; css?: string } | undefined;
type View = {
  root: HTMLElement;
  api: ReturnType<typeof createReactAPI>;
  Component: React.ComponentType<ReactPanelProps>;
  ui: WorkUI;
};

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
        <h2 className="text-base font-semibold">「{manifest.name}」的 React 界面已关闭</h2>
        <p className="text-muted-foreground">此界面将在 Work 主窗口中运行，可以访问工作台和本机接口。点击启用后直接加载。</p>
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        <Button disabled={busy} onClick={() => void review()}>
          启用 React 界面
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
      ReactDOM: typeof ReactDOM & { WorkFocusScope: typeof WorkFocusScope; WorkDismissableLayer: typeof WorkDismissableLayer };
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
  const extra = usePanelMethods(extension, page, !previewTheme);
  const { attachPreview, previewSlot } = useFilePreview(visible);
  const { pickModel, modelPicker } = usePluginModelPicker(visible);
  const canPickModel = useEffectEvent(() => visible && !previewTheme);
  const initialMethods = useEffectEvent(() => extra);
  const pageState = useEffectEvent(() => lifecycle?.state);
  const emit = usePanelEvents(visible, (event, payload) => view?.api.emit(event, payload));
  const shellFields = useShellFields('theme', 'workspace');
  const readShell = useEffectEvent(() => shellFields);
  usePageScroll(host, lifecycle, !!view);
  const { theme, liquid } = usePluginAppearance();
  useLayoutEffect(() => {
    view?.api.updateMethods(extra);
  }, [view, extra]);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node || !view) return;
    // Child layout effects run before the shell sets the new palette. Read it
    // after that commit but before paint, ignoring superseded theme changes.
    let cancelled = false;
    let applied: string[] = [];
    queueMicrotask(() => {
      if (cancelled) return;
      const { colorScheme, tokens, material } = designTokens(previewTheme);
      node.style.colorScheme = colorScheme;
      view.root.setAttribute('class', colorScheme);
      if (material) view.root.dataset['workMaterial'] = material;
      else delete view.root.dataset['workMaterial'];
      applied = Object.keys(tokens);
      for (const [key, value] of Object.entries(tokens)) node.style.setProperty(key, value);
      view.api.emit('theme', { colorScheme });
    });
    return () => {
      cancelled = true;
      for (const key of applied) node.style.removeProperty(key);
    };
  }, [view, previewTheme, shellFields.shell.theme, theme, liquid]);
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
      return install;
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
      Object.assign(root.style, { height: '100%', minHeight: '0', minWidth: '0', display: 'flex', flexDirection: 'column' });
      // Default body portals must stay styled and hidden with their panel.
      const createPortal: typeof ReactDOM.createPortal = (children, container, key) =>
        ReactDOM.createPortal(children, container === document.body ? root : container, key);
      const result = create({ React, ReactDOM: { ...ReactDOM, createPortal, WorkFocusScope, WorkDismissableLayer }, jsxRuntime });
      if (!result?.Component) throw new Error('React 入口必须默认导出一个组件');
      const style = document.createElement('style');
      style.textContent = result.css ?? '';
      shadow.replaceChildren(style, root);
      const allowedChats = new Set<string>();
      function requireRead(capability: string) {
        const install = currentInstall(getPlugins(), current, surface, id);
        if (!install || !hasGrant(install, current, capability)) throw new Error('请先授予插件读取权限');
      }
      const WorkspaceChat: WorkUI['WorkspaceChat'] = (target) =>
        allowedChats.has(target.groupId + ':' + target.tabId) ? <pluginUI.WorkspaceChat {...target} /> : null;
      const previews = attachPreview(node, current, surface, id, instance, ctrl.signal);
      const FilePreview: WorkUI['FilePreview'] = ({ fileRef }) => <PanelFilePreview previews={previews} fileRef={fileRef} />;
      const api = createReactAPI(
        node,
        current,
        surface,
        id,
        instance,
        methods,
        initialMethods(),
        ctrl.signal,
        pageState(),
        async (method, params, signal) => {
          check();
          if (method.startsWith('preview.')) return previews.call(method, params, signal);
          const { shell, actions } = readShell();
          const input = params as {
            tasks?: ExecutionTaskBinding[];
            allocate?: boolean;
            route?: import('../../../../packages/plugin-sdk/src/sdk').JSONValue;
            id?: string;
            draft?: boolean;
            deliveryOpen?: boolean;
            task?: ExecutionTaskBinding;
            sessionRef?: string;
          };
          if (method === 'work.context') {
            requireRead('workspace:read');
            return { path: shell.workspace.path, branch: shell.workspace.branch };
          }
          if (method === 'work.closePage') {
            actions.closePluginPage();
            return { closed: true };
          }
          if (method === 'work.chooseProject') {
            requireRead('workspace:read');
            return new Promise((resolve, reject) => {
              let selected = false;
              void actions
                .chooseProject((path) => {
                  selected = true;
                  resolve({ path });
                })
                .then(() => {
                  if (!selected) resolve(null);
                }, reject);
            });
          }
          if (method === 'work.openSession') {
            const checkSession = () => {
              check();
              requireRead('chat:read');
              if (signal.aborted || node.closest('[inert]')) throw new Error('已取消打开会话');
            };
            checkSession();
            const sessionRef = input?.sessionRef;
            if (typeof sessionRef !== 'string' || !sessionRef || sessionRef.length > 128 || Object.keys(input).length !== 1)
              throw new Error('会话引用无效，请刷新会话列表后重试');
            const raw = await PluginService.frameCall.with({ signal })(
              current,
              surface,
              instance,
              'work.resolveSession',
              JSON.stringify({ sessionRef }),
            );
            checkSession();
            const record = JSON.parse(raw) as import('../../../mygo').SessionRecord;
            // Search only reuses a tab for the same log path and snapshot.
            const target = await actions.openSessionRecord(record, undefined, 'search');
            if (!target || (await target.ready) !== 'ready') throw new Error('无法读取完整会话，请刷新会话列表后重试');
            checkSession();
            if (surface === 'leftSidebar') actions.closePluginPage();
            return { opened: true };
          }
          if (method === 'work.openChat')
            return actions.openPluginChat(current, params as WorkWorkspaceChatInput).then((target) => {
              check();
              allowedChats.add(target.groupId + ':' + target.tabId);
              return target;
            });
          if (method === 'work.openTaskPane') {
            if (!input.task?.ref?.runId || !input.task.ref.taskId || !input.task.ref.dispatchId) throw Error('插件任务无效');
            const task = input.task;
            actions.openPluginTask({
              ...task,
              page: { scope: current, panel: id, route: { topic: task.topicId, task: JSON.parse(JSON.stringify(task.ref)) } },
            });
            return { opened: true };
          }
          if (method === 'work.navigate') {
            actions.openPluginPage({ scope: current, panel: id, ...(input.route === undefined ? {} : { route: input.route }) });
            return { opened: true };
          }
          if (method === 'work.paneState') {
            if (typeof input.id === 'string')
              actions.updatePluginPane(input.id, { draft: !!input.draft, deliveryOpen: !!input.deliveryOpen }, current.key);
            return {};
          }
          if (!Array.isArray(input.tasks) || input.tasks.length > 128) throw Error('插件任务列表无效');
          actions.syncPluginPanes(
            input.tasks.map((task) => ({
              ...task,
              page: { scope: current, panel: id, route: { topic: task.topicId, task: JSON.parse(JSON.stringify(task.ref)) } },
            })),
            input.allocate !== false,
          );
          return {};
        },
        (params, controller) =>
          pickModel(
            node,
            params,
            controller,
            () => callPanel(current, surface, instance, 'model.list', {}, controller.signal),
            () => {
              if (!check().trusted || !canPickModel()) throw new Error('请在已授权的插件面板中选择模型');
            },
          ),
      );
      off = subscribePanel(current, id, instance, (event, payload) => emit(event, payload));
      clearTimeout(timer);
      tracePlugin(debug, '加载', 'react', performance.now() - began);
      setView({ root, api, Component: memo(result.Component), ui: { ...pluginUI, WorkspaceChat, FilePreview } });
    }
    void load(node).catch((e) => stop(pluginError(e) || 'React 界面加载失败'));
    return () => stop();
  }, [key, hash, project, identity, epoch, surface, id, attempt, emit, pickModel, attachPreview]);
  const loading = (
    <p role="status" className="text-muted-foreground m-auto p-4 text-xs">
      正在加载 React 界面…
    </p>
  );
  return (
    <div
      className="@container/plugin-preview relative flex min-h-0 min-w-0 flex-1 flex-col"
      data-plugin-surface={surface}
      data-plugin-renderer="react"
    >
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
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @xl/plugin-preview:flex-row">
        <div
          className="scrollbar-sleek min-h-0 w-full min-w-0 flex-1 overflow-auto overscroll-contain"
          data-plugin-react-host=""
          hidden={!view}
          ref={host}
        />
        {previewSlot}
      </div>
      {modelPicker}
      {view &&
        ReactDOM.createPortal(
          <Suspense fallback={loading}>
            <PreviewVisible value={visible}>
              <view.Component work={view.api.work} visible={visible} ui={view.ui} route={lifecycle?.route} />
            </PreviewVisible>
          </Suspense>,
          view.root,
        )}
    </div>
  );
}
