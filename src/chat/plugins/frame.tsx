import { tracePlugin } from './debug-events';
import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { PluginService, type PluginDocument, type PluginRef, type PluginRequest } from '../../mygo';
import { useShellFields } from '../store';
import { Button } from '../ui/button';
import { usePageRetention, type PageLifecycle } from './page-lifecycle';
import { usePluginAppearance } from './appearance';
import { frameHTML } from './frame-shell';
import { pluginError } from './client';
import type { Extension } from './model';
import { designTokens, usePanelEvents, usePanelMethods, subscribePanel, callPanel, panelAction } from './panel-host';
import { useApproval } from './review';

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
  const { theme } = usePluginAppearance();
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  const [ready, mark] = useState(false);
  const visible = usePageRetention(lifecycle, ready && !error);
  const isVisible = useEffectEvent(() => visible);
  const { approve, dialog } = useApproval(visible);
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
  }, [shell.theme, theme, previewTheme]);
  const { key, hash, project, epoch, identity } = scope;
  const { kind, id } = item;
  const surface = page ? 'leftSidebar' : kind;
  const extensions = JSON.stringify(item.extensions);
  const extraMethods = usePanelMethods({ manifest, item }, page);
  const panelMethods = useEffectEvent(() => extraMethods);
  const emit = usePanelEvents(visible, (event, payload) => channel.current?.postMessage({ kind: 'evt', event, payload }));
  useEffect(() => {
    if (ready && kind === 'panels') channel.current?.postMessage({ kind: 'panelMethods', methods: extraMethods });
  }, [extraMethods, ready, kind]);
  useEffect(() => {
    const current = { key, hash, project, identity, epoch };
    const debug = JSON.stringify(current);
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
        if (!isVisible()) throw new Error('请在可见的插件页面中操作');
        let result: unknown;
        if (node && panelMethods().includes(method)) {
          result = panelAction(node, current, id, method, params);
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
          result = await callPanel(current, surface, nonce, method, params, ctrl.signal);
          if (method === 'worklog.generate') {
            // Never pass the one-use review to the iframe. Only the trusted
            // Work dialog can confirm the model, date and task count.
            if (channel.current !== port || !isVisible()) {
              await PluginService.cancel((result as PluginRequest).id);
              throw new Error('已取消生成');
            }
            const request = await reviewWorklog(result as PluginRequest);
            if (!request) throw new Error('已取消生成');
            if (channel.current !== port || !isVisible() || document.hidden) {
              await PluginService.cancel(request.id);
              throw new Error('请在可见的工作日志面板中操作');
            }
            result = JSON.parse(await PluginService.generateWorklog.with(opts)(request.id));
          } else if (method === 'worklog.openSource') {
            if (channel.current !== port || !isVisible()) throw new Error('请在可见的工作日志面板中操作');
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
    const off = subscribePanel(current, id, nonce, (event, payload) => {
      if (!ctrl.signal.aborted && channel.current) emit(event, payload);
    });
    void Promise.all([
      PluginService.asset.with(opts)(key, hash, surface, id),
      PluginService.methods.with(opts)(current, surface, id, nonce),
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
  }, [key, hash, project, epoch, identity, surface, id, extensions, doc, page, actions, previewTheme, emit, attempt]);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-plugin-surface={surface} data-plugin-renderer="iframe">
      {dialog}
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
