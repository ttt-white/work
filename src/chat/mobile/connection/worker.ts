import url, { wasmBytes } from 'virtual:work-mobile-wasm';
import { identityStore } from './storage';

const scope = globalThis as typeof globalThis & {
  Go: new () => { importObject: WebAssembly.Imports; run(instance: WebAssembly.Instance): Promise<void> };
  workIdentity: string | undefined;
  workChanged: () => void;
  workReady: (error: string) => void;
  workReply: (id: number, error: string, json: string, unknownOutcome?: boolean) => void;
  workInvoke: (id: number, raw?: string) => void;
  saveWorkIdentity: (raw: string, done: (success: boolean) => void) => void;
};

// coder/websocket 1.8.17 waits for the close handshake in its synchronous
// error callback. WebKit cannot deliver the subsequent close event while
// that callback is blocked. Use the authoritative close event in this
// dedicated worker. It carries both clean and unclean network shutdowns.
scope.WebSocket = class extends WebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols);
    this.addEventListener('error', (event) => event.stopImmediatePropagation());
  }
  override close(code?: number, reason?: string) {
    // Native browser API accepts 1000 and application codes only.
    super.close(code !== undefined && code !== 1000 && code < 3000 ? 4000 : code, reason);
  }
};

// Fetch reports decoded bytes while Content-Length can be the size on the
// wire. Use the compiled byte count, and keep streaming into the compiler.
async function moduleResponse() {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error('无法加载连接模块');
  if (!response.body || typeof TransformStream === 'undefined') return response;
  let loaded = 0;
  let previous = -1;
  const progress = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      const percent = Math.min(100, Math.floor((100 * loaded) / wasmBytes));
      if (percent === 100 || percent >= previous + 5) {
        postMessage({ progress: percent });
        previous = percent;
      }
      controller.enqueue(chunk);
    },
  });
  return new Response(response.body.pipeThrough(progress), {
    headers: { 'Content-Type': response.headers.get('Content-Type') ?? '' },
  });
}

class DeviceStorageError extends Error {}

async function boot() {
  const go = new scope.Go();
  const [wasm, store] = await Promise.all([
    WebAssembly.instantiateStreaming(moduleResponse(), go.importObject),
    identityStore().catch(() => {
      throw new DeviceStorageError('无法读取手机身份，请检查浏览器存储权限并关闭其他 Work 标签页后重试。');
    }),
  ]);
  scope.workIdentity = store.initial;
  scope.saveWorkIdentity = (raw, done) => {
    void store.save(raw).then(
      () => done(true),
      () => done(false),
    );
  };
  scope.workChanged = () => postMessage({ changed: true });
  const startup = { failed: false };
  scope.workReady = (error) => {
    startup.failed = !!error;
    postMessage({ id: 0, error });
  };
  scope.workReply = (id, error, json, unknownOutcome) =>
    postMessage({ id, error, unknownOutcome, value: error ? undefined : JSON.parse(json) });
  scope.onmessage = ({ data }) => {
    if (data.cancel) scope.workInvoke(data.id);
    else scope.workInvoke(data.id, JSON.stringify(data.request));
  };
  await go.run(wasm.instance);
  if (!startup.failed) postMessage({ id: 0, error: '连接服务已退出，请刷新重试' });
}
void boot().catch((error: unknown) => {
  postMessage({ id: 0, error: error instanceof DeviceStorageError ? error.message : '无法启动加密连接，请检查网络及 HTTPS 证书后刷新。' });
});
