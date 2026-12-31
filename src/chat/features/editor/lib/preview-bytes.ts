import { AppService, type WorkspaceDocument } from '@/mygo';
import { isRemote } from '../../../shared/lib/remote-window';

// Remote calls and Vite use the original RPC format. A ticket contains no
// filename and can only be redeemed once from the issuing WebView.
function binaryPreviews() {
  return !isRemote && (location.protocol === 'mygo:' || location.hostname === 'mygo.localhost');
}
const ticket = /^\/_work-preview\/[a-f0-9]{48}$/;
const bytes = new WeakMap<WorkspaceDocument, Blob>();
export const previewBlob = (document: WorkspaceDocument) => bytes.get(document);

// A plugin's Blob.type is arbitrary. Only send recognized signatures to native
// browser decoders, and apply the same raster pixel limit as transcript_media.go.
function attachmentType(buffer: ArrayBuffer): string {
  const data = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const head = String.fromCharCode(...data.subarray(0, 128));
  const raster = (type: string, w: number, h: number) => (w > 0 && h > 0 && w * h <= 32_000_000 ? type : '');
  if (head.startsWith('%PDF-')) return 'application/pdf';
  if (data.length >= 24 && head.startsWith('\x89PNG\r\n\x1a\n\0\0\0\rIHDR'))
    return raster('image/png', view.getUint32(16), view.getUint32(20));
  if (data.length >= 13 && /^GIF8[79]a/.test(head))
    return raster('image/gif', view.getUint16(6, true), view.getUint16(8, true));
  if (head.startsWith('\xff\xd8\xff')) {
    // Skip metadata to the first JPEG start-of-frame segment, never scan the full file.
    for (let i = 2; i + 9 <= data.length && data[i] === 0xff; ) {
      const marker = data[i + 1]!;
      if (marker === 0xda || marker === 0xd9) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return raster('image/jpeg', view.getUint16(i + 7), view.getUint16(i + 5));
      const length = view.getUint16(i + 2);
      if (length < 2) break;
      i += length + 2;
    }
  }
  if (head.startsWith('RIFF')) {
    if (head.startsWith('WAVE', 8)) return 'audio/wav';
    if (head.startsWith('WEBPVP8', 8) && data.length >= 30) {
      if (head[15] === 'X')
        return raster('image/webp', (view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
      if (head[15] === 'L' && data[20] === 0x2f) {
        const size = view.getUint32(21, true);
        return raster('image/webp', (size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1);
      }
      if (head.startsWith(' ', 15) && head.startsWith('\x9d\x01\x2a', 23))
        return raster('image/webp', view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    }
  }
  if (head.startsWith('OggS\0')) return 'audio/ogg';
  if (head.startsWith('ID3') && data.length >= 10 && data[3]! >= 2 && data[3]! <= 4) return 'audio/mpeg';
  if (data.length >= 4 && data[0] === 0xff && (data[1]! & 0xe6) === 0xe2) return 'audio/mpeg';
  if (head.startsWith('\x1a\x45\xdf\xa3') && head.includes('webm')) return 'video/webm';
  if (head.startsWith('ftyp', 4) && view.getUint32(0) >= 12) {
    const brand = head.slice(8, 12);
    if (/^M4[AB] $/.test(brand)) return 'audio/mp4';
    if (/^(isom|iso\d|mp4[12]|avc1|M4V |dash)$/.test(brand)) return 'video/mp4';
  }
  return '';
}

export async function attachmentDocument(input: Blob): Promise<WorkspaceDocument> {
  // Strip File metadata, user-supplied MIME and any subclass property overrides.
  const blob = Blob.prototype.slice.call(input);
  if (blob.size > 64 << 20) throw new Error('单个预览附件不能超过 64 MiB');
  const mime = attachmentType(await blob.slice(0, 64 << 10).arrayBuffer());
  const kind = mime === 'application/pdf' ? 'pdf' : mime.split('/')[0] || 'binary';
  const doc = { kind, size: blob.size, version: crypto.randomUUID(), content: '' };
  bytes.set(doc, blob.slice(0, blob.size, mime || 'application/octet-stream'));
  return doc;
}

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
