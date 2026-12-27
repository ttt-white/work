import { AppService, type WorkspaceDocument } from '@/mygo';
import { isRemote } from './remote-window';

// Remote calls and Vite use the original RPC format. A ticket contains no
// filename and can only be redeemed once from the issuing WebView.
function binaryPreviews() {
  return !isRemote && (location.protocol === 'mygo:' || location.hostname === 'mygo.localhost');
}
const ticket = /^\/_work-preview\/[a-f0-9]{48}$/;
const bytes = new WeakMap<WorkspaceDocument, Blob>();
export const previewBlob = (document: WorkspaceDocument) => bytes.get(document);

async function redeem(path: string, signal?: AbortSignal) {
  const response = await fetch(path, { cache: 'no-store', credentials: 'omit', redirect: 'error', ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error('预览内容已过期');
  return response.blob();
}

export async function readDocument(project: string, name: string, version: string, signal?: AbortSignal) {
  const options = signal ? { signal } : {};
  if (binaryPreviews()) {
    const document = await AppService.readEditorPreview.with(options)(project, name, version);
    if (!['pdf','image','audio','video'].includes(document.kind) || !ticket.test(document.content)) return document;
    try {
      const blob = await redeem(document.content, signal);
      if (blob.size !== document.size) throw new Error('预览内容不完整');
      bytes.set(document, blob);
      document.content = '';
      return document;
    } catch {
      signal?.throwIfAborted();
      // Some older WebViews cannot fetch under a custom scheme. Re-authorize
      // and read the file normally instead of reusing the failed ticket.
    }
  }
  return AppService.readEditorDocument.with(options)(project, name, version);
}

export async function inlineImage(project: string, source: string, signal: AbortSignal) {
  if (binaryPreviews()) {
    const path = await AppService.readInlineImage.with({ signal })(project, source);
    if (!ticket.test(path)) return path;
    try {
      const blob = await redeem(path, signal);
      signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
      return url;
    } catch { signal.throwIfAborted(); }
  }
  return AppService.readTranscriptImage.with({ signal })(project, source);
}

// Only a deliberate Save needs the data URL accepted by the existing binding.
export async function forImageSave(url: string) {
  if (!url.startsWith('blob:')) return url;
  const blob = await (await fetch(url)).blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}
