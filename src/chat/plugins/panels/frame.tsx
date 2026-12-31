import { useWebReview } from '../workspace/web-review';
import { tracePlugin } from './debug-events';
import {
  useContext,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { PluginService, type PluginDocument, type PluginRef, type PluginRequest } from '../../../mygo';
import { useShellFields } from '../../store';
import { Button } from '../../ui/button';
import { usePageRetention, type PageLifecycle } from './page-lifecycle';
import { usePluginAppearance } from '../appearance/appearance';
import { maxPageState } from './page-memory';
import { pageKey, panelAsset } from './page-assets';
import { projectAnchor, projectMethods, ProjectPickerContext } from './use-plugin-projects';
import { frameHTML } from './frame-shell';
import { getPlugins, pluginError } from '../client';
import { projectCapability, resolvePluginPage, type Extension } from '../model';
import {
  panelAPIVersion,
  designTokens,
  usePanelEvents,
  usePanelMethods,
  subscribePanel,
  callPanel,
  panelAction,
} from './panel-host';
import { useApproval } from '../workspace/review';
import { useProjectLinks } from './project-links';
import { Channel } from 'mygo-runtime';
import { useDesktopGrant, useDesktopReview } from '../workspace/desktop-review';
import { desktopDraft } from '../workspace/desktop-draft';
import { usePluginModelPicker } from '../chat/model-picker';
import { useFilePreview } from './use-file-preview';

export type FrameActions = { flush: () => Promise<void> };
type Handlers = { edit?: (data: string) => void; save?: () => void };
type Props = {
  previewTheme?: string | undefined;
  scope: PluginRef;
  extension: Extension;
  page?: boolean;
  lifecycle?: PageLifecycle | undefined;
  doc?: PluginDocument;
  ref?: Ref<FrameActions>;
} & Handlers;
function documentData(doc: PluginDocument, extensions: string[]) {
  const content = doc.bytes
    ? { kind: 'bytes', bytes: Uint8Array.from(atob(doc.data), (ch) => ch.charCodeAt(0)).buffer }
    : { kind: 'text', text: doc.data };
  const ext = extensions
    .filter((ext) => doc.path.toLowerCase().endsWith(ext.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  return { version: 1, readOnly: false, content, fileType: ext?.slice(1) };
}
function serializeEdit(bytes: boolean, input: unknown) {
  const edit = input as null | undefined | { baseVersion?: number; content?: { kind: string; bytes: unknown; text: unknown } };
  const data = edit?.content;
  if (edit?.baseVersion !== 1 || !data) throw new Error('文档版本已失效');
  if (
    !bytes &&
    data.kind === 'text' &&
    typeof data.text === 'string' &&
    !data.text.includes('\0') &&
    new TextEncoder().encode(data.text).byteLength <= 2 << 20
  )
    return data.text;
  if (bytes && data.kind === 'bytes' && data.bytes instanceof ArrayBuffer && data.bytes.byteLength <= 8 << 20) {
    const parts: string[] = [];
    const value = new Uint8Array(data.bytes);
    for (let i = 0; i < value.length; i += 0x4000) parts.push(String.fromCharCode(...value.subarray(i, i + 0x4000)));
    return btoa(parts.join(''));
  }
  throw new Error('文档格式不匹配或内容过大');
}
export default function PluginFrame({
  previewTheme,
  scope,
  extension: { manifest, item },
  page = false,
  lifecycle,
  doc,
  ref,
  edit,
  save,
}: Props) {
  const { shell, actions } = useShellFields('theme');
  const { theme, liquid } = usePluginAppearance();
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  const [ready, mark] = useState(false);
  const visible = usePageRetention(lifecycle, ready && !error);
  const isVisible = useEffectEvent(() => visible);
  const pageState = useEffectEvent(() => lifecycle?.state);
  const { approve, dismiss, dialog } = useApproval(visible);
  const { chooseProjects, projectDialog } = useProjectLinks(visible);
  const { pickModel, modelPicker } = usePluginModelPicker(visible);
  const modelCall = useRef<{ id: number; ctrl: AbortController } | null>(null);
  useLayoutEffect(() => {
    const hide = () => {
      if (!visible || document.hidden) modelCall.current?.ctrl.abort();
    };
    hide();
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [visible]);
  const reviewModel = useEffectEvent(async (request: PluginRequest, signal: AbortSignal, live: () => boolean) => {
    if (!request.id || request.operation.kind !== 'model.generate' || !request.operation.prompt)
      throw new Error('模型确认已失效，请重试');
    const cancel = () => dismiss(request.id);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await approve(manifest, scope, request.operation, request, live);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  });
  const { review: reviewDesktop, dismiss: dismissDesktop, dialog: desktopDialog } = useDesktopReview(visible, scope, manifest);
  const desktopInstance = useRef('');
  const {
    access: trialAccess,
    review: reviewWeb,
    dismiss: dismissWeb,
    dialog: webDialog,
  } = useWebReview(visible, scope, manifest);
  useLayoutEffect(() => {
    const hide = () => {
      if (desktopInstance.current && (!visible || document.hidden)) {
        dismissDesktop();
        void PluginService.hideDesktopFrame(desktopInstance.current).catch(() => {});
      }
    };
    hide();
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [visible, dismissDesktop]);
  const reviewWorklog = useEffectEvent((request: PluginRequest) => {
    if (!request.id || request.operation.kind !== 'worklog.generate' || !request.operation.worklog)
      throw new Error('工作日志确认已失效，请重新打开插件');
    return approve(manifest, scope, request.operation, request);
  });
  const frame = useRef<HTMLIFrameElement>(null);
  const channel = useRef<MessagePort | null>(null);
  const flushing = useRef<{ id: number; finish: (error?: string) => void } | null>(null);
  const callbacks = useRef<Handlers>({});
  const sequence = useRef(0);
  useLayoutEffect(() => {
    callbacks.current = { ...(edit && { edit }), ...(save && { save }) };
  }, [edit, save]);
  useImperativeHandle(
    ref,
    () => ({
      flush: () =>
        new Promise<void>((resolve, reject) => {
          if (!channel.current || flushing.current) {
            reject(new Error('插件编辑器未就绪'));
            return;
          }
          const id = ++sequence.current;
          const timer = window.setTimeout(() => flushing.current?.finish('插件未及时返回编辑内容，未写入文件'), 5000);
          flushing.current = {
            id,
            finish(message) {
              clearTimeout(timer);
              flushing.current = null;
              if (message) reject(new Error(message));
              else resolve();
            },
          };
          channel.current.postMessage({ kind: 'req', id, method: 'editor.flush' });
        }),
    }),
    [],
  );
  useEffect(() => {
    channel.current?.postMessage({ kind: 'evt', event: 'theme', payload: designTokens(previewTheme) });
  }, [shell.theme, theme, previewTheme, liquid]);
  const { key, hash, project, epoch, identity } = scope;
  const nextScope = useRef(scope);
  const projectUpdates = useRef(false);
  useLayoutEffect(() => {
    nextScope.current = scope;
  }, [scope]);
  const { kind, id } = item;
  const surface = page ? 'leftSidebar' : kind;
  const extensions = JSON.stringify(item.extensions);
  const baseMethods = usePanelMethods({ manifest, item }, page, !previewTheme);
  const { attachPreview, previewSlot } = useFilePreview(visible);
  const projects = useContext(ProjectPickerContext);
  const projectPage = !!(page && lifecycle && !previewTheme);
  const projectReader = projectPage && !!projectCapability({ manifest, item });
  const extraMethods = useMemo(
    () => (projectPage ? [...baseMethods, ...(projectReader ? projectMethods : ['work.setProjectSwitchBlocked'])] : baseMethods),
    [baseMethods, projectPage, projectReader],
  );
  const projectAction = useEffectEvent((node: HTMLIFrameElement, method: string, params: unknown) => {
    const target = { scope, panel: id };
    if (!projectPage || projects?.key !== pageKey(target) || !resolvePluginPage(getPlugins(), target))
      throw new Error('当前项目已变化，请重新打开插件');
    if (method === 'work.currentProject') return projects.displayName ? { displayName: projects.displayName } : null;
    if (method === 'work.enableProjectUpdates') {
      projects.enableUpdates();
      projectUpdates.current = true;
      return;
    }
    if (method === 'work.setProjectSwitchBlocked') {
      const blocked = (params as { blocked?: unknown } | null)?.blocked;
      if (typeof blocked !== 'boolean') throw new Error('无效的项目切换状态');
      projects.setBlocked(blocked);
      return;
    }
    const activated = 'userActivation' in navigator && navigator.userActivation.isActive;
    if (document.hidden || document.activeElement !== node || !node.getClientRects().length || !activated)
      throw new Error('请在可见的插件页中点击切换项目');
    projects.open(projectAnchor(node, params));
    return { opened: true };
  });
  const panelMethods = useEffectEvent(() => extraMethods);
  const emit = usePanelEvents(visible, (event, payload) => channel.current?.postMessage({ kind: 'evt', event, payload }));
  const projectBinding = JSON.stringify([project, epoch, identity]);
  const lastProjectName = useRef({ name: projects?.displayName, binding: projectBinding });
  useLayoutEffect(() => {
    if (!visible || !projects) return;
    const previous = lastProjectName.current;
    lastProjectName.current = { name: projects.displayName, binding: projectBinding };
    if (ready && projectReader && previous.binding === projectBinding && previous.name !== projects.displayName)
      emit('host.methodsChanged', {});
  }, [ready, visible, projectReader, projects, projectBinding, emit]);
  const desktopGranted = useDesktopGrant(scope);
  const previousAccess = useRef(trialAccess);
  useLayoutEffect(() => {
    if (previousAccess.current === trialAccess) return;
    previousAccess.current = trialAccess;
    if (ready && manifest.capabilities.some((value) => ['testing:trial', 'testing:web'].includes(value)))
      emit('host.methodsChanged', {});
  }, [trialAccess, ready, manifest, emit]);
  const previousDesktopGrant = useRef(desktopGranted);
  useLayoutEffect(() => {
    if (previousDesktopGrant.current === desktopGranted) return;
    previousDesktopGrant.current = desktopGranted;
    if (ready && manifest.capabilities.includes('testing:desktop')) emit('host.methodsChanged', {});
  }, [desktopGranted, ready, manifest, emit]);
  useEffect(() => {
    if (ready && kind === 'panels') channel.current?.postMessage({ kind: 'panelMethods', methods: extraMethods });
  }, [extraMethods, ready, kind]);
  useEffect(() => {
    const current = { key, hash, project, identity, epoch };
    const debug = JSON.stringify(current);
    const began = performance.now();
    const node = frame.current;
    if (!node) return;
    const reused = channel.current;
    const ctrl = new AbortController(),
      opts = { signal: ctrl.signal };
    const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const previews = !doc && !previewTheme ? attachPreview(node, current, surface, id, nonce, ctrl.signal) : undefined;
    const calls = new Map<number, AbortController>();
    let methods: string[] = [],
      requests = 0,
      windowStart = 0;
    const watchdog = window.setTimeout(() => stop('插件页面未在规定时间内连接'), 15000);
    function stop(message?: string, keep = false) {
      if (ctrl.signal.aborted) return;
      dismissWeb();
      clearTimeout(watchdog);
      modelCall.current?.ctrl.abort();
      modelCall.current = null;
      ctrl.abort();
      for (const call of calls.values()) call.abort();
      calls.clear();
      if (desktopInstance.current === nonce) {
        desktopInstance.current = '';
        dismissDesktop();
      }
      if (keep) channel.current?.postMessage({ kind: 'projectChanging' });
      else {
        channel.current?.close();
        channel.current = null;
      }
      flushing.current?.finish('插件页面已关闭');
      void PluginService.detachFrame(nonce).catch(() => {});
      if (message) {
        tracePlugin(debug, '错误', 'frame', performance.now() - began);
        fail(message);
        node?.removeAttribute('srcdoc');
      }
    }
    async function receive(port: MessagePort, { data }: MessageEvent) {
      if (ctrl.signal.aborted || port !== channel.current || !data || typeof data !== 'object' || data.context !== nonce) return;
      const now = performance.now();
      if (now - windowStart > 10000) {
        windowStart = now;
        requests = 0;
      }
      if (data.kind === 'cancel') {
        calls.get(data.id)?.abort();
        return;
      }
      if (++requests > 180) {
        stop('插件请求过于频繁，已关闭页面');
        return;
      }
      if (data.kind === 'evt') {
        if (data.event === 'page.state') {
          const memory = pageState();
          if (!memory) return;
          if (typeof data.data === 'string' && data.data.length <= maxPageState) {
            try {
              JSON.parse(data.data);
              memory.setSerialized(data.data);
            } catch {
              // Discard invalid JSON from the iframe.
            }
          }
          memory.setScroll(data.scroll);
          return;
        }
        tracePlugin(debug, '事件', data.event);
        if (data.event === 'page.closed') stop('插件页面已离开，连接已关闭');
        else if (doc && data.event === 'editor.save') callbacks.current.save?.();
        return;
      }
      if (!Number.isSafeInteger(data.id) || data.id < 1) return;
      if (data.kind === 'res') {
        if (data.id === flushing.current?.id) flushing.current?.finish(data.error ? '插件无法提交编辑缓冲区' : undefined);
        return;
      }
      const { method, params } = data;
      if (data.kind !== 'req' || typeof method !== 'string' || method.length > 128) return;
      if (calls.has(data.id) || calls.size >= 32) {
        port.postMessage({ kind: 'res', id: data.id, error: '请求重复或过于频繁' });
        return;
      }
      const request = new AbortController();
      const requestSignal = request.signal;
      calls.set(data.id, request);
      try {
        if (!isVisible()) throw new Error('请在可见的插件页面中操作');
        let result: unknown;
        if (node && panelMethods().includes(method)) {
          if (previews && method.startsWith('preview.')) result = await previews.call(method, params, requestSignal);
          else
            result = projectMethods.includes(method)
              ? projectAction(node, method, params)
              : panelAction(node, current, id, method, params);
        } else if (doc && method === 'editor.applyEdit') {
          const value = serializeEdit(doc.bytes, params);
          callbacks.current.edit?.(value);
          result = { ok: true };
        } else {
          if (!methods.includes(method)) throw new Error('此插件接口不可用');
          if (method === 'model.pick' && (!navigator.userActivation?.isActive || document.activeElement !== node))
            throw new Error('请在可见的插件面板中点击选择模型');
          if (
            ['worklog.openSource', 'worklog.generate', 'worklog.export'].includes(method) &&
            (!node || document.hidden || document.activeElement !== node || !node.getClientRects().length)
          )
            throw new Error('请在可见的工作日志面板中操作');
          const desktop = desktopInstance.current === nonce;
          const web =
            (methods.includes('testing.trial.status') || methods.includes('testing.runtime.status')) &&
            method.startsWith('testing.');
          if (web && (!node || previewTheme || document.hidden || !node.getClientRects().length))
            throw Error('请在可见的网页试跑页面操作');
          if (
            web &&
            [
              'testing.drafts.importSelection',
              'testing.runs.preview',
              'testing.runs.start',
              'testing.models.select',
              'testing.runtime.ensure',
              'testing.assets.save',
              'testing.replay.openVideo',
            ].includes(method) &&
            (!navigator.userActivation?.isActive || document.activeElement !== node)
          )
            throw Error('请在可见的网页试跑页面中点击操作');
          if (
            !web &&
            [
              'testing.drafts.importSelection',
              'testing.desktop.select',
              'testing.desktop.read',
              'testing.runs.preview',
              'testing.runs.start',
            ].includes(method)
          ) {
            if (!desktop) throw new Error('请从本机测试整页操作');
            if (
              !node ||
              document.hidden ||
              document.activeElement !== node ||
              !node.getClientRects().length ||
              previewTheme ||
              ((method !== 'testing.desktop.read' || !(params as { cursor?: number })?.cursor) &&
                !navigator.userActivation?.isActive)
            )
              throw new Error('请在可见的本机测试整页中点击操作');
          }
          const refresh = method === 'model.list' && (params as { refresh?: boolean } | null)?.refresh === true;
          if (
            refresh ||
            method === 'model.begin' ||
            method === 'model.generate' ||
            method === 'model.pick' ||
            method === 'project.select' ||
            method === 'directory.select' ||
            method === 'directory.remove'
          ) {
            if (!node || previewTheme || document.hidden || document.activeElement !== node || !node.getClientRects().length)
              throw new Error('请在可见的插件面板中操作');
          }
          if (method === 'model.begin' && !navigator.userActivation?.isActive) throw new Error('请在插件面板中主动提交请求');
          if (refresh) {
            if (!navigator.userActivation?.isActive) throw new Error('请点击面板中的刷新按钮');
            await actions.refreshModels();
            if (requestSignal.aborted || channel.current !== port || !isVisible() || document.hidden)
              throw new Error('插件面板已关闭');
          }
          if (method === 'model.pick') {
            const listMethod = methods.includes('model.list') ? 'model.list' : 'worklog.models';
            result = await pickModel(
              node!,
              params,
              request,
              () => callPanel(current, surface, nonce, listMethod, {}, requestSignal),
              () => {
                if (channel.current !== port || !isVisible()) throw new Error('模型列表已失效，请重新打开插件');
              },
            );
          } else if (method === 'directory.select' || method === 'directory.remove') {
            if (!navigator.userActivation?.isActive) throw new Error('请在插件面板中点击目录操作');
            result = await callPanel(current, surface, nonce, method, method === 'directory.select' ? {} : params, requestSignal);
          } else if (method === 'project.select') {
            if (!navigator.userActivation?.isActive) throw new Error('请在插件面板中点击关联项目');
            // Never forward picker arguments or the project catalog across the iframe port.
            result = await chooseProjects(manifest.name, current, surface, nonce, requestSignal);
          } else if (method === 'model.generate') {
            if (modelCall.current) throw new Error('上一次模型调用尚未结束');
            const op = { id: data.id as number, ctrl: request };
            modelCall.current = op;
            const { signal } = op.ctrl;
            const live = () => !signal.aborted && channel.current === port && isVisible() && !document.hidden;
            try {
              // Only the host can mark a verified, single-use model selection as linked.
              const pending = (await callPanel(current, surface, nonce, method, params, requestSignal)) as
                PluginRequest | { linked: true; id: string };
              const request = 'linked' in pending ? pending : await reviewModel(pending, signal, live);
              if (!request || !live()) {
                if (request) await PluginService.cancel(request.id);
                result = { cancelled: true };
              } else {
                const out = new Channel<string>((text) => {
                  if (live()) port.postMessage({ kind: 'delta', id: op.id, text });
                });
                const text = await PluginService.generateModel.with({ signal })(request.id, out);
                result = live() ? { text } : { cancelled: true };
              }
            } finally {
              if (modelCall.current === op) modelCall.current = null;
            }
          } else {
            result = await callPanel(current, surface, nonce, method, params, requestSignal);
          }
          if (web && page) {
            result = await reviewWeb(
              current,
              nonce,
              method,
              result,
              () => channel.current === port && isVisible() && !document.hidden && !requestSignal.aborted,
            );
          }
          if (method === 'testing.drafts.importSelection') {
            if (result !== true || channel.current !== port || !isVisible() || document.hidden || requestSignal.aborted)
              throw new Error('测试页面已失效');
            result = desktopDraft.take(getPlugins(), { scope: current, panel: id });
          }
          if (desktop && (method === 'testing.desktop.select' || method === 'testing.runs.start')) {
            // A duplicate start may return only the already-issued batch ID.
            const prior = (result as { runId?: unknown })?.runId;
            if (method === 'testing.runs.start' && typeof prior === 'string') result = { runId: prior };
            else
              result = await reviewDesktop(
                nonce,
                result,
                () => channel.current === port && isVisible() && !document.hidden && !requestSignal.aborted,
              );
          }
          if (method === 'worklog.generate') {
            // Keep the one-use request in the host and execute the validated
            // model, date and task count directly.
            if (requestSignal.aborted || channel.current !== port || !isVisible()) {
              await PluginService.cancel((result as PluginRequest).id);
              throw new Error('已取消生成');
            }
            const request = await reviewWorklog(result as PluginRequest);
            if (!request) throw new Error('已取消生成');
            if (requestSignal.aborted || channel.current !== port || !isVisible() || document.hidden) {
              await PluginService.cancel(request.id);
              throw new Error('请在可见的工作日志面板中操作');
            }
            result = JSON.parse(await PluginService.generateWorklog.with({ signal: requestSignal })(request.id));
          } else if (method === 'worklog.openSource') {
            if (requestSignal.aborted || channel.current !== port || !isVisible())
              throw new Error('请在可见的工作日志面板中操作');
            await actions.openWorklogSource(result as Parameters<typeof actions.openWorklogSource>[0]);
            result = { opened: true };
          }
        }
        tracePlugin(debug, '调用', method, performance.now() - now);
        if (!ctrl.signal.aborted && channel.current === port) port.postMessage({ kind: 'res', id: data.id, result });
      } catch (e) {
        tracePlugin(debug, '错误', method, performance.now() - now);
        if (!ctrl.signal.aborted && channel.current === port)
          port.postMessage({ kind: 'res', id: data.id, error: pluginError(e), cancelled: requestSignal.aborted });
      } finally {
        calls.delete(data.id);
      }
    }
    function connect(e: MessageEvent) {
      if (
        channel.current ||
        e.origin !== 'null' ||
        !node?.contentWindow ||
        e.source !== node.contentWindow ||
        e.data?.protocol !== panelAPIVersion.protocol ||
        e.data?.nonce !== nonce ||
        e.ports.length !== 1
      )
        return;
      const port = e.ports[0]!;
      channel.current = port;
      clearTimeout(watchdog);
      port.onmessage = (event) => void receive(port, event);
      port.onmessageerror = () => stop('插件页面消息无效');
      port.postMessage({
        kind: 'evt',
        event: 'hello',
        payload: { theme: designTokens(previewTheme), doc: doc ? documentData(doc, JSON.parse(extensions)) : null },
      });
      tracePlugin(debug, '加载', 'hello', performance.now() - began);
      mark(true);
    }
    window.addEventListener('message', connect, opts);
    if (reused) reused.onmessage = (event) => void receive(reused, event);
    const off = subscribePanel(current, id, nonce, (event, payload) => {
      if (!ctrl.signal.aborted && channel.current) emit(event, payload);
    });
    void Promise.all([
      reused ? Promise.resolve('') : panelAsset(current, surface, id, ctrl.signal),
      PluginService.methods.with(opts)(current, surface, id, nonce),
    ])
      .then(([html, list]) => {
        if (ctrl.signal.aborted) {
          void PluginService.detachFrame(nonce).catch(() => {});
          return;
        }
        methods = list.some((m) => m === 'model.list' || m === 'worklog.models') ? [...list, 'model.pick'] : list;
        if (page && list.includes('testing.desktop.select')) desktopInstance.current = nonce;
        if (reused) {
          clearTimeout(watchdog);
          reused.postMessage({ kind: 'projectChanged', nonce, methods, state: pageState()?.getSerialized() ?? 'null' });
        } else
          node.srcdoc = frameHTML(html, methods, nonce, doc ? 'editor' : page ? 'page' : 'panel', panelMethods(), pageState());
      })
      .catch((e) => stop(pluginError(e)));
    return () => {
      off();
      const next = nextScope.current;
      stop(
        undefined,
        projectUpdates.current &&
          (next.project !== project || next.epoch !== epoch || next.identity !== identity) &&
          next.key === key &&
          next.hash === hash,
      );
    };
  }, [
    key,
    hash,
    project,
    epoch,
    identity,
    surface,
    id,
    extensions,
    doc,
    page,
    actions,
    previewTheme,
    emit,
    manifest.name,
    attachPreview,
    chooseProjects,
    pickModel,
    attempt,
    reviewWeb,
    dismissWeb,
    reviewDesktop,
    dismissDesktop,
  ]);
  return (
    <div
      className="@container/plugin-preview relative flex min-h-0 min-w-0 flex-1 flex-col"
      data-plugin-surface={surface}
      data-plugin-renderer="iframe"
    >
      {dialog}
      {projectDialog}
      {modelPicker}
      {desktopDialog}
      {webDialog}
      {!ready && !error && (
        <p className="text-muted-foreground absolute inset-0 grid place-items-center p-4 text-xs" role="status">
          正在连接插件…
        </p>
      )}
      {error ? (
        <div role="alert" className="m-auto space-y-3 p-4 text-sm wrap-anywhere">
          <p className="text-destructive">{error}</p>
          {!doc && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                mark(false);
                fail('');
                retry((n) => n + 1);
              }}
            >
              重试
            </Button>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col @xl/plugin-preview:flex-row">
          <iframe
            ref={frame}
            title={manifest.name + ' · ' + (page ? item.leftSidebarTitle : item.title)}
            className="min-h-0 w-full min-w-0 flex-1 border-none"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'"
          />
          {previewSlot}
        </div>
      )}
    </div>
  );
}
