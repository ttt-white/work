import { PluginService, type PluginRef } from '../../../mygo';
import { attachmentDocument, previewBlob } from '../../features/editor/lib/preview-bytes';
import { getPlugins, subscribePlugins } from '../client';
import { featureEnabled, hasGrant } from '../model';
import { previewStatus, type PreviewFile } from '../workspace/preview-model';

export type PreviewSlot = { sessionId: string; fileRef: string; name: string; target: 'inline' | 'dialog' };
export type PanelPreviews = ReturnType<typeof connectPreviews>;

// One registry per connection, even if the same iframe stays mounted across a project switch.
export function connectPreviews(
  node: HTMLElement,
  scope: PluginRef,
  surface: string,
  entry: string,
  instance: string,
  lifetime: AbortSignal,
  show: (slot?: PreviewSlot) => void,
  openTab: (project: string, path: string) => () => void,
) {
  const files = new Map<string, PreviewFile>();
  const tabs = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  let active: PreviewSlot | undefined;
  let generation = 0;
  let reading = 0;
  const notify = () => listeners.forEach((fn) => fn());
  const current = () => {
    const snapshot = getPlugins();
    if (
      lifetime.aborted ||
      snapshot?.project !== scope.project ||
      snapshot.identity !== scope.identity ||
      snapshot.epoch !== scope.epoch
    )
      return;
    return snapshot.installed.find(
      (p) =>
        p.enabled &&
        !p.current.manifest.problems.length &&
        p.current.manifest.key === scope.key &&
        p.current.manifest.hash === scope.hash &&
        featureEnabled(p, surface, entry),
    );
  };
  function check(signal: AbortSignal, workspace = false) {
    signal.throwIfAborted();
    const install = current();
    if (!install || !node.isConnected || node.closest('[inert]') || !node.getClientRects().length || document.hidden)
      throw new Error('请在当前项目的可见插件页面中预览');
    if (workspace && !hasGrant(install, scope, 'workspace:read')) throw new Error('未授权读取工作区');
  }
  function close(sessionId: string) {
    if (active?.sessionId === sessionId) {
      generation++;
      active = undefined;
      show();
      return { closed: true };
    }
    const dismiss = tabs.get(sessionId);
    tabs.delete(sessionId);
    dismiss?.();
    return { closed: !!dismiss };
  }
  function invalidate() {
    const install = current();
    for (const [ref, file] of files) {
      if (!install || (file.path && !hasGrant(install, scope, 'workspace:read'))) files.delete(ref);
    }
    if (active && !files.has(active.fileRef)) close(active.sessionId);
    if (!install || !hasGrant(install, scope, 'workspace:read')) tabs.clear();
    notify();
  }
  const unsubscribe = subscribePlugins(invalidate);
  lifetime.addEventListener(
    'abort',
    () => {
      unsubscribe();
      // Tabs deliberately opened by the user now belong to Work, not to the cached panel.
      invalidate();
      listeners.clear();
    },
    { once: true },
  );

  function remember(file: PreviewFile) {
    const fileRef = crypto.randomUUID();
    // Account for resident data only. A disk-backed range reader doesn't cache its entire file here.
    let chars = file.doc.content.length;
    let blobBytes = previewBlob(file.doc)?.size ?? 0;
    for (const item of files.values()) {
      chars += item.doc.content.length;
      blobBytes += previewBlob(item.doc)?.size ?? 0;
    }
    for (const [key, item] of files) {
      if (files.size < 16 && chars <= 24 << 20 && blobBytes + chars * 2 <= 128 << 20) break;
      if (key === active?.fileRef) continue;
      chars -= item.doc.content.length;
      blobBytes -= previewBlob(item.doc)?.size ?? 0;
      files.delete(key);
    }
    files.set(fileRef, file);
    notify();
    return { fileRef };
  }

  async function call(method: string, params: unknown, signal: AbortSignal) {
    check(signal, method === 'preview.file');
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('预览参数无效');
    const { path, name, content, fileRef, sessionId, target = 'inline' } = params as Record<string, unknown>;
    if (method === 'preview.close' && typeof sessionId === 'string') return close(sessionId);
    if (method === 'preview.create') {
      if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[/\\\p{Cc}\p{Cf}]/u.test(name))
        throw new Error('请提供文件名，不要包含路径');
      if (content instanceof Blob) {
        const doc = await attachmentDocument(content);
        check(signal);
        return remember({ name, doc });
      }
      if (typeof content !== 'string' || content.length > 128 << 10 || content.includes('\0'))
        throw new Error('预览文本无效或过大');
      const size = new TextEncoder().encode(content).byteLength;
      if (size > 128 << 10) throw new Error('预览文本超过 128 KiB');
      return remember({ name, doc: { kind: 'text', size, version: crypto.randomUUID(), content } });
    }
    if (method === 'preview.file') {
      if (typeof path !== 'string' || !path || path.length > 4096) throw new Error('请提供工作区相对路径');
      if (reading >= 2) throw new Error('正在读取其他预览文件，请稍后重试');
      reading++;
      try {
        const doc = await PluginService.previewFile.with({ signal })(scope, surface, instance, path);
        check(signal, true);
        const validate = async (signal: AbortSignal) => {
          check(signal, true);
          try {
            await PluginService.validatePreviewFile.with({ signal })(scope, surface, instance, path, doc.version);
          } catch {
            signal.throwIfAborted();
            throw new Error('文件或权限已变更，请重新选择文件');
          }
          check(signal, true);
        };
        return remember({ name: path.split('/').pop()!, path, project: scope.project, doc, validate });
      } catch {
        // Filesystem errors may include absolute paths. Only return an actionable status to the caller.
        signal.throwIfAborted();
        throw new Error('无法预览此文件，请检查项目、文件和读取权限');
      } finally {
        reading--;
      }
    }
    if (typeof fileRef !== 'string' || (method !== 'preview.resolve' && method !== 'preview.open'))
      throw new Error('预览请求无效');
    const file = files.get(fileRef);
    if (!file) throw new Error('文件引用已失效，请重新选择文件');
    if (method === 'preview.open' && target !== 'inline') {
      if (target !== 'dialog' && target !== 'tab') throw new Error('不支持此预览位置');
      if (!navigator.userActivation?.isActive || (document.activeElement !== node && !node.shadowRoot))
        throw new Error('请在可见插件页面中点击打开预览');
    }
    const request = method === 'preview.open' ? ++generation : generation;
    await file.validate?.(signal);
    check(signal, !!file.path);
    if (files.get(fileRef) !== file) throw new Error('文件引用已失效，请重新选择文件');
    if (method === 'preview.resolve') return previewStatus(getPlugins(), file);
    if (request !== generation) throw new DOMException('已切换预览', 'AbortError');
    const id = crypto.randomUUID();
    if (target === 'tab') {
      if (!file.project || !file.path) throw new Error('只能在标签页中打开项目文件');
      if (tabs.size >= 16) tabs.delete(tabs.keys().next().value!);
      tabs.set(id, openTab(file.project, file.path));
    } else {
      active = { sessionId: id, fileRef, name: file.name, target: target === 'dialog' ? 'dialog' : 'inline' };
      show(active);
    }
    return { sessionId: id };
  }
  return {
    call,
    close,
    read: (ref: string) => files.get(ref),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
