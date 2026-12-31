import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { PluginService, type PluginRef } from '../../../mygo';
import { previewBlob } from '../../features/editor/lib/preview-bytes';
import { getPlugins } from '../client';
import { type Extension } from '../model';
import { previewHTML } from './preview-bridge';
import { rendererChoices, validRange, type PreviewFile } from './preview-model';

// Decode straight into the buffer the renderer will own. Older WebViews
// need atob; avoid the intermediate array created by Uint8Array.from(string).
function decodeChunk(encoded: string): ArrayBuffer {
  const direct = (Uint8Array as typeof Uint8Array & { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (direct) return direct(encoded).buffer;
  const binary = atob(encoded);
  const data = new Uint8Array(binary.length);
  for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i);
  return data.buffer;
}

export function PreviewFrame({
  file,
  provider,
  scope,
  failed,
}: {
  file: PreviewFile;
  provider: Extension;
  scope: PluginRef;
  failed: (message: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const fail = useEffectEvent(failed);
  const { key, hash, project, identity, epoch } = scope;
  const { id } = provider.item;
  useEffect(() => {
    const node = frame.current!;
    const controller = new AbortController();
    const { signal } = controller;
    const nonce = crypto.randomUUID();
    const ref = { key, hash, project, identity, epoch };
    let port: MessagePort | undefined;
    let text: Uint8Array<ArrayBuffer> | undefined;
    let active = 0;
    const timeout = setTimeout(() => end('预览器启动超时'), 30000);
    function close() {
      clearTimeout(timeout);
      window.removeEventListener('message', connect);
      controller.abort();
      port?.close();
    }
    function end(message: string) {
      if (signal.aborted) return;
      close();
      fail(message);
    }
    function live() {
      const snapshot = getPlugins();
      return (
        !signal.aborted &&
        snapshot?.project === project &&
        snapshot.identity === identity &&
        snapshot.epoch === epoch &&
        rendererChoices(snapshot, file).some(
          (ext) => ext.manifest.key === key && ext.manifest.hash === hash && ext.item.id === id,
        )
      );
    }
    async function read(request: number, offset: number, length: number) {
      if (!live()) return end('预览已失效');
      if (!validRange(file.doc.size, offset, length) || active >= 4) {
        port?.postMessage({ id: request, error: '读取范围无效或并发请求过多' });
        return;
      }
      active++;
      try {
        await file.validate?.(signal);
        signal.throwIfAborted();
        let bytes: ArrayBuffer;
        if (file.path) {
          const encoded = await PluginService.readPreviewChunk.with({ signal })(
            ref,
            id,
            file.path,
            file.doc.version,
            offset,
            length,
          );
          bytes = decodeChunk(encoded);
          await file.validate?.(signal);
        } else {
          const blob = previewBlob(file.doc);
          if (blob) bytes = await blob.slice(offset, offset + length).arrayBuffer();
          else {
            text ??= new TextEncoder().encode(file.doc.content);
            bytes = text.slice(offset, offset + length).buffer;
          }
        }
        if (!live() || bytes.byteLength !== Math.min(length, file.doc.size - offset)) return end('文件已变更，请重新打开');
        port?.postMessage({ id: request, bytes }, [bytes]);
      } catch {
        end('文件已更改或预览权限已失效，请重新打开');
      } finally {
        active--;
      }
    }
    function connect(event: MessageEvent) {
      if (port || event.source !== node.contentWindow || event.data?.nonce !== nonce || event.ports.length !== 1) return;
      window.removeEventListener('message', connect);
      port = event.ports[0]!;
      port.onmessage = ({ data }) => {
        if (signal.aborted) return;
        if (data?.kind === 'ready') {
          clearTimeout(timeout);
          setReady(true);
        } else if (data?.kind === 'failed') {
          end(typeof data.message === 'string' && data.message ? data.message.slice(0, 160) : '预览器无法显示该文件');
        } else if (data?.kind === 'read' && Number.isSafeInteger(data.id)) void read(data.id, data.offset, data.length);
      };
    }
    window.addEventListener('message', connect);
    void PluginService.asset
      .with({ signal })(key, hash, 'previewProviders', id)
      .then((html) => {
        if (!live()) return end('预览已失效');
        node.srcdoc = previewHTML(html, file.name, file.doc.size, nonce);
      })
      .catch(() => end('无法加载预览器'));
    return close;
  }, [key, hash, project, identity, epoch, id, file]);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-preview-provider={key + '/' + id}>
      {!ready && (
        <span role="status" className="text-muted-foreground absolute inset-0 grid place-items-center text-xs">
          正在加载预览…
        </span>
      )}
      <iframe
        ref={frame}
        title={provider.manifest.name + ' · ' + file.name}
        className="min-h-0 w-full flex-1 border-none"
        style={{ visibility: ready ? 'visible' : 'hidden' }}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'"
      />
    </div>
  );
}
