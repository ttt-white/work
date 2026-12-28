import { tracePlugin } from './debug-events';
import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { events, PluginService, type PluginDocument, type PluginRef, type PluginRequest } from '../../mygo';
import { useShell } from '../store';
import { usePluginAppearance } from './appearance';
import { frameHTML } from './frame-shell';
import { getPlugins, pluginError, requestPlugin, usePlugins } from './client';
import { openDraftMethod, panelDraft, supportsPanelTask, panelTask, panelTaskMethods } from './panel-task';
import { enabledTasks, featureEnabled, resolvePluginPage, type Extension } from './model';
import { useApproval } from './review';

export type FrameActions = { flush: () => Promise<void> };
type Handlers = { edit?: (data: string) => void; save?: () => void };
type Props = {
  previewTheme?: string;
  scope: PluginRef;
  extension: Extension;
  page?: boolean;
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
function designTokens(preview?: string) {
  const node = document.documentElement,
    styles = getComputedStyle(node);
  const tokens: Record<string, string> = {};
  for (const name of [
    'background',
    'foreground',
    'border',
    'input',
    'card',
    'card-foreground',
    'primary',
    'primary-foreground',
    'accent',
    'accent-foreground',
    'muted',
    'muted-foreground',
    'popover',
    'popover-foreground',
    'floating-surface',
    'floating-border',
    'floating-border-default',
    'panel-surface',
    'panel-border-default',
    'menu-border-default',
    'menu-separator',
    'menu-separator-default',
    'ring',
    'destructive',
    'secondary',
    'secondary-foreground',
    'status-success',
    'status-warning',
    'status-warning-text',
    'sidebar',
    'sidebar-foreground',
    'sidebar-border',
    'sidebar-accent',
    'sidebar-accent-foreground',
    'sidebar-ring',
  ]) {
    const value = styles.getPropertyValue('--' + name).trim();
    if (value && CSS.supports('color', value)) tokens['--work-' + name] = value;
  }
  const radius = styles.getPropertyValue('--radius').trim();
  if (radius && CSS.supports('border-radius', radius)) tokens['--work-radius'] = radius;
  if (preview) {
    const dark = preview === 'dark';
    for (const k of ['background', 'card', 'popover', 'panel-surface', 'floating-surface'])
      tokens['--work-' + k] = dark ? '#18181b' : '#ffffff';
    for (const k of ['foreground', 'card-foreground', 'popover-foreground', 'primary'])
      tokens['--work-' + k] = dark ? '#fafafa' : '#18181b';
    tokens['--work-primary-foreground'] = dark ? '#18181b' : '#fafafa';
    tokens['--work-muted'] = dark ? '#27272a' : '#f4f4f5';
    tokens['--work-muted-foreground'] = dark ? '#a1a1aa' : '#52525b';
    tokens['--work-border'] = dark ? '#3f3f46' : '#e4e4e7';
    return { colorScheme: preview, tokens };
  }
  return { colorScheme: node.classList.contains('dark') ? 'dark' : 'light', tokens };
}
export default function PluginFrame({
  previewTheme,
  scope,
  extension: { manifest, item },
  page = false,
  doc,
  ref,
  edit,
  save,
}: Props) {
  const { shell, actions } = useShell();
  const { theme } = usePluginAppearance();
  const { approve, dialog } = useApproval();
  const reviewWorklog = useEffectEvent((request: PluginRequest) => {
    if (!request.id || request.operation.kind !== 'worklog.generate' || !request.operation.worklog)
      throw new Error('工作日志确认已失效，请重新打开插件');
    return approve(manifest, scope, request.operation, request);
  });
  const frame = useRef<HTMLIFrameElement>(null);
  const channel = useRef<MessagePort | null>(null);
  const flushing = useRef<{ id: number; finish: (error?: string) => void } | null>(null);
  const callbacks = useRef<Handlers>({});
  const [error, fail] = useState('');
  const [ready, mark] = useState(false);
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
  }, [shell.theme, theme, previewTheme]);
  const { key, hash, project, epoch, identity } = scope;
  const { kind, id } = item;
  const surface = page ? 'leftSidebar' : kind;
  const extensions = JSON.stringify(item.extensions);
  const { snapshot } = usePlugins();
  const install = snapshot?.installed.find(
    (i) => i.enabled && i.current.manifest.key === key && i.current.manifest.hash === hash,
  );
  const active = !!install && featureEnabled(install, surface, id);
  const allowPage =
    active && !page && !doc && kind === 'panels' && !!item.leftSidebarTitle && featureEnabled(install, 'leftSidebar', id);
  const allowTask = active && !doc && supportsPanelTask(kind, { ...manifest, tasks: enabledTasks(install) });
  // A change to a sibling feature must not reload the iframe or discard its draft.
  const panelMethods = useEffectEvent(() => [
    ...(allowTask ? [...panelTaskMethods, openDraftMethod] : []),
    ...(allowPage ? ['work.openPage'] : []),
  ]);
  useEffect(() => {
    if (ready && kind === 'panels') channel.current?.postMessage({ kind: 'panelMethods', methods: panelMethods() });
  }, [allowTask, allowPage, ready, kind]);
  useEffect(() => {
    const debug = JSON.stringify({ key, hash, project, identity, epoch });
    const began = performance.now();
    const node = frame.current;
    if (!node) return;
    const ctrl = new AbortController(),
      opts = { signal: ctrl.signal };
    const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    let methods: string[] = [],
      requests = 0,
      windowStart = 0,
      inflight = 0;
    const watchdog = window.setTimeout(() => stop('插件页面未在规定时间内连接'), 15000);
    function stop(message?: string) {
      if (ctrl.signal.aborted) return;
      clearTimeout(watchdog);
      ctrl.abort();
      channel.current?.close();
      channel.current = null;
      flushing.current?.finish('插件页面已关闭');
      void PluginService.detachFrame(nonce).catch(() => {});
      if (message) {
        tracePlugin(debug, '错误', 'frame', performance.now() - began);
        fail(message);
        node?.removeAttribute('srcdoc');
      }
    }
    async function receive(port: MessagePort, { data }: MessageEvent) {
      if (ctrl.signal.aborted || port !== channel.current || !data || typeof data !== 'object') return;
      const now = performance.now();
      if (now - windowStart > 10000) {
        windowStart = now;
        requests = 0;
      }
      if (++requests > 180 || inflight >= 32) {
        stop('插件请求过于频繁，已关闭页面');
        return;
      }
      if (data.kind === 'evt') {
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
      inflight++;
      try {
        let result: unknown;
        if (method === 'work.openPage' && panelMethods().includes(method)) {
          // Never accept a path, plugin ID or destination from a sandbox. The
          // only target is this live, user-activated panel's own rail page.
          if (
            !node ||
            document.hidden ||
            document.activeElement !== node ||
            !node.getClientRects().length ||
            !('userActivation' in navigator) ||
            !navigator.userActivation.isActive
          )
            throw new Error('请在可见的插件面板中点击打开页面');
          const target = resolvePluginPage(getPlugins(), { scope: { key, hash, project, epoch, identity }, panel: id });
          if (!target) throw new Error('插件或项目已变化，请重新打开面板');
          requestPlugin({ kind: 'page', ...target });
          result = { opened: true };
        } else if ((panelTaskMethods.includes(method) || method === openDraftMethod) && panelMethods().includes(method)) {
          if (!node || document.hidden || document.activeElement !== node || !node.getClientRects().length)
            throw new Error('请在可见的插件面板中选择任务');
          const intent = method === openDraftMethod ? panelDraft : panelTask;
          requestPlugin(intent(getPlugins(), { key, hash, project, epoch, identity }, params));
          result = { opened: true };
        } else if (doc && method === 'editor.applyEdit') {
          const value = serializeEdit(doc.bytes, params);
          callbacks.current.edit?.(value);
          result = { ok: true };
        } else {
          if (!methods.includes(method)) throw new Error('此插件接口不可用');
          if (
            ['worklog.openSource', 'worklog.generate', 'worklog.export'].includes(method) &&
            (!node || document.hidden || document.activeElement !== node || !node.getClientRects().length)
          )
            throw new Error('请在可见的工作日志面板中操作');
          const raw = JSON.stringify(params ?? {});
          if (!raw || raw.length > (method === 'plugin.request' || method === 'storage.set' ? (256 << 10) + 1024 : 128 << 10))
            throw new Error('插件请求过大');
          // A write already submitted by the focused editor must survive
          // immediate rail navigation. The backend still checks the frame,
          // grant, content hash and revision before saving it.
          const call = method === 'worklog.edit' ? PluginService.frameCall : PluginService.frameCall.with(opts);
          const reply = await call({ key, hash, project, epoch, identity }, surface, nonce, method, raw);
          result = JSON.parse(reply);
          if (method === 'worklog.generate') {
            // Never pass the one-use review to the iframe. Only the trusted
            // Work dialog can confirm the model, date and task count.
            if (channel.current !== port) return;
            const request = await reviewWorklog(result as PluginRequest);
            if (!request) throw new Error('已取消生成');
            if (channel.current !== port || document.hidden) {
              await PluginService.cancel(request.id);
              throw new Error('请在可见的工作日志面板中操作');
            }
            result = JSON.parse(await PluginService.generateWorklog.with(opts)(request.id));
          } else if (method === 'worklog.openSource') {
            if (channel.current !== port) return;
            await actions.openWorklogSource(result as Parameters<typeof actions.openWorklogSource>[0]);
            result = { opened: true };
          }
        }
        tracePlugin(debug, '调用', method, performance.now() - now);
        if (channel.current === port) port.postMessage({ kind: 'res', id: data.id, result });
      } catch (e) {
        tracePlugin(debug, '错误', method, performance.now() - now);
        if (channel.current === port) port.postMessage({ kind: 'res', id: data.id, error: pluginError(e) });
      } finally {
        inflight--;
      }
    }
    function connect(e: MessageEvent) {
      if (
        channel.current ||
        e.origin !== 'null' ||
        !node?.contentWindow ||
        e.source !== node.contentWindow ||
        e.data?.protocol !== 'work.plugin.1' ||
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
    const off = events.pluginSignaled.on((signal) => {
      if (
        ctrl.signal.aborted ||
        signal.key !== key ||
        signal.hash !== hash ||
        signal.identity !== identity ||
        signal.epoch !== epoch ||
        (signal.instance && signal.instance !== nonce) ||
        !channel.current
      )
        return;
      tracePlugin(debug, '事件', signal.type);
      if (signal.type === 'panel.post') {
        const post = JSON.parse(signal.data);
        if (typeof post.event !== 'string' || (post.panel && post.panel !== id && post.panel.id !== id)) return;
        channel.current.postMessage({ kind: 'evt', event: 'post:' + post.event, payload: post.payload });
      } else if (
        [
          'storage.changed',
          'settings.changed',
          'worklog.changed',
          'workspace.changed',
          'agent.status.changed',
          'editor.typography.changed',
        ].includes(signal.type)
      ) {
        channel.current.postMessage({ kind: 'evt', event: signal.type, payload: JSON.parse(signal.data) });
      }
    });
    void Promise.all([
      PluginService.asset.with(opts)(key, hash, surface, id),
      PluginService.methods.with(opts)({ key, hash, project, epoch, identity }, surface, id, nonce),
    ])
      .then(([html, list]) => {
        if (ctrl.signal.aborted) {
          void PluginService.detachFrame(nonce).catch(() => {});
          return;
        }
        methods = list;
        node.srcdoc = frameHTML(html, methods, nonce, doc ? 'editor' : page ? 'page' : 'panel', panelMethods());
      })
      .catch((e) => stop(pluginError(e)));
    return () => {
      off();
      stop();
    };
  }, [key, hash, project, epoch, identity, surface, id, extensions, doc, page, actions, previewTheme]);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-plugin-surface={surface}>
      {dialog}
      {!ready && !error && (
        <p className="text-muted-foreground absolute inset-0 grid place-items-center p-4 text-xs" role="status">
          正在连接插件…
        </p>
      )}
      {error ? (
        <p className="text-destructive p-4 text-sm wrap-anywhere" role="alert">
          {error}
        </p>
      ) : (
        <iframe
          ref={frame}
          title={manifest.name + ' · ' + (page ? item.leftSidebarTitle : item.title)}
          className="min-h-0 w-full flex-1 border-none"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'"
        />
      )}
    </div>
  );
}
