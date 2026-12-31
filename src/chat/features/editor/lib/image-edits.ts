import type { ImageSize } from './image-viewport.ts';

export type Point = { x: number; y: number };
export type ImageTool = 'draw' | 'comment' | 'remove' | 'erase' | 'resize';
export type Shape = 'pen' | 'arrow' | 'rect' | 'ellipse' | 'text';
// Each mark keeps the dimensions at the time it was drawn. A free resize
// stretches earlier marks with the image, but a new brush stays circular.
export type Stroke = { kind: Exclude<Shape, 'text'> | 'erase'; size: ImageSize; color: string; width: number; points: Point[] };
export type Caption = { kind: 'text'; size: ImageSize; color: string; width: number; point: Point; text: string };
export type ImageComment = { size: ImageSize; point: Point; end?: Point; text: string; radius: number };
export type ImageFrame = ImageSize & {
  marks: (Stroke | Caption)[];
  comments: ImageComment[];
  mask?: Uint8Array;
};

export const maxPixels = 32_000_000;
export const maxSide = 16_384;
export function validSize({ width, height }: ImageSize) {
  return [width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= maxSide) && width * height <= maxPixels;
}

// Limit the interactive backing store to 16 MiB. Export always uses the requested size.
export function previewSize({ width, height }: ImageSize): ImageSize {
  const scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(4_194_304 / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

export function resizeDimensions(size: ImageSize, field: keyof ImageSize, value: number, locked: boolean): ImageSize {
  if (!locked) return { ...size, [field]: value };
  return field === 'width'
    ? { width: value, height: Math.max(1, Math.round((value * size.height) / size.width)) }
    : { height: value, width: Math.max(1, Math.round((value * size.width) / size.height)) };
}

export function sourcePoint(client: Point, box: ImageSize & { left: number; top: number }, source: ImageSize): Point {
  const map = (v: number, start: number, span: number, n: number) => Math.max(0, Math.min(1, (v - start) / span)) * n;
  return { x: map(client.x, box.left, box.width, source.width), y: map(client.y, box.top, box.height, source.height) };
}

export function imageNote(comments: Pick<ImageComment, 'text'>[], message: string) {
  return [message.trim(), ...comments.map(({ text }, index) => '图中标记 ' + (index + 1) + '：' + text)]
    .filter(Boolean)
    .join('\n');
}

export function editedName(original: string) {
  const stem =
    (original.split(/[\\/]/).pop() ?? '')
      .replace(/[?#].*$/, '')
      .replace(/\.(png|jpe?g|webp|gif|bmp|avif)$/i, '')
      .trim() || '图片';
  return stem.replace(/-编辑$/, '') + '-编辑.png';
}

export type EditHistory = { past: ImageFrame[]; current: ImageFrame; future: ImageFrame[] };
export type EditAction = ImageFrame | 'undo' | 'redo';
export function editHistory({ past, current, future }: EditHistory, action: EditAction): EditHistory {
  if (action === 'undo') {
    const previous = past.at(-1);
    return previous ? { past: past.slice(0, -1), current: previous, future: [current, ...future] } : { past, current, future };
  }
  if (action === 'redo') {
    const next = future[0];
    return next ? { past: [...past, current], current: next, future: future.slice(1) } : { past, current, future };
  }
  // Strokes and masks are shared between versions. Bound retained masks as well as the action count.
  const versions = [...past, current].slice(-60);
  let bytes = 0;
  const masks = new Set<Uint8Array>();
  if (action.mask) masks.add(action.mask);
  for (let i = versions.length - 1; i >= 0; i--) {
    const mask = versions[i]!.mask;
    if (!mask || masks.has(mask)) continue;
    masks.add(mask);
    bytes += mask.byteLength;
    if (bytes > 32_000_000) {
      versions.splice(0, i + 1);
      break;
    }
  }
  return { past: versions, current: action, future: [] };
}
