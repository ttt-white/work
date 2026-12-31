import { maxPixels, type Caption, type ImageComment, type ImageFrame, type Point, type Stroke } from './image-edits';
import type { ImageSize } from './image-viewport';

type Context = CanvasRenderingContext2D;
export function naturalSize(image: HTMLImageElement) {
  return { width: image.naturalWidth, height: image.naturalHeight };
}

function checkedContext(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx || (typeof ctx.isContextLost === 'function' && ctx.isContextLost())) throw new Error('无法读取图片');
  return ctx;
}

function context(canvas: HTMLCanvasElement, size: ImageSize) {
  if (!size.width || !size.height || size.width * size.height > maxPixels) throw new Error('图片未加载或尺寸过大');
  if (canvas.width !== size.width) canvas.width = size.width;
  if (canvas.height !== size.height) canvas.height = size.height;
  return checkedContext(canvas);
}

export function imageCanvas(image: HTMLImageElement, mask?: Uint8Array) {
  const ctx = context(document.createElement('canvas'), naturalSize(image));
  ctx.drawImage(image, 0, 0);
  if (mask) {
    const { width, height } = ctx.canvas;
    if (mask.length !== width * height) throw new Error('背景与原图尺寸不一致');
    // Avoid allocating a second full RGBA buffer for large images.
    const rows = Math.max(1, Math.floor(1_048_576 / width));
    for (let top = 0; top < height; top += rows) {
      const pixels = ctx.getImageData(0, top, width, Math.min(rows, height - top));
      for (let i = 0; i < pixels.data.length / 4; i++) {
        const removed = mask[top * width + i]!;
        if (removed) pixels.data[4 * i + 3] = pixels.data[4 * i + 3]! * (1 - removed / 255);
      }
      ctx.putImageData(pixels, 0, top);
    }
  }
  return ctx;
}

export function pngData(canvas: HTMLCanvasElement) {
  checkedContext(canvas);
  const url = canvas.toDataURL('image/png');
  if (!url.startsWith('data:image/png;base64,')) throw new Error('图片尺寸超过当前设备限制，请缩小后重试');
  return url;
}

export function asPNG(image: HTMLImageElement) {
  const { canvas } = imageCanvas(image);
  try {
    return pngData(canvas);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function stroke(ctx: Context, { kind, points, color, width }: Stroke) {
  const a = points[0]!,
    b = points.at(-1)!;
  const dx = b.x - a.x,
    dy = b.y - a.y;
  ctx.save();
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = ctx.fillStyle = color;
  if (kind === 'erase') ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  if (kind === 'rect') ctx.rect(a.x, a.y, dx, dy);
  else if (kind === 'ellipse') ctx.ellipse(a.x + dx / 2, a.y + dy / 2, Math.abs(dx) / 2, Math.abs(dy) / 2, 0, 0, Math.PI * 2);
  else if (kind === 'arrow') {
    const theta = Math.atan2(dy, dx),
      head = Math.min(5 * width, Math.hypot(dx, dy) * 0.55);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    for (const angle of [theta - 0.52, theta + 0.52]) {
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - Math.cos(angle) * head, b.y - Math.sin(angle) * head);
    }
  } else if (points.length === 1) {
    ctx.arc(a.x, a.y, width / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  } else {
    ctx.moveTo(a.x, a.y);
    for (const point of points) ctx.lineTo(point.x, point.y);
  }
  ctx.stroke();
  ctx.restore();
}

function caption(ctx: Context, mark: Caption) {
  const { color, point, width, text, size } = mark;
  ctx.save();
  ctx.font = '600 ' + width + 'px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const max = Math.min(size.width, ctx.measureText(text).width);
  const x = Math.min(point.x, size.width - max),
    y = Math.max(width / 2, Math.min(point.y, size.height - width / 2));
  ctx.lineWidth = width / 10;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color === '#ffffff' ? '#222' : '#fff';
  ctx.fillStyle = color;
  ctx.strokeText(text, x, y, max);
  ctx.fillText(text, x, y, max);
  ctx.restore();
}

export function pinLocation({ point, radius, size }: ImageComment): Point {
  const clamp = (n: number, max: number) => Math.max(radius, Math.min(max - radius, n));
  return { x: clamp(point.x, size.width), y: clamp(point.y, size.height) };
}

function comment(ctx: Context, mark: ImageComment, index: number) {
  const { radius: r, point, end } = mark;
  const { x, y } = pinLocation(mark);
  ctx.save();
  ctx.fillStyle = '#1259c3';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = r / 6;
  if (end) {
    const w = end.x - point.x,
      h = end.y - point.y;
    ctx.strokeRect(point.x, point.y, w, h);
    ctx.strokeStyle = '#1259c3';
    ctx.lineWidth = r / 8;
    ctx.strokeRect(point.x, point.y, w, h);
    ctx.strokeStyle = '#fff';
  }
  ctx.shadowColor = 'rgba(0,0,0,0.33)';
  ctx.shadowBlur = r * 0.35;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.9, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.stroke();
  ctx.font = 'bold ' + r + 'px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.fillText(String(index + 1), x, y + r * 0.04, r * 1.45);
  ctx.restore();
}

// Zoom, pan and the transparency grid are display-only.
export function renderImage(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  base: HTMLCanvasElement | null,
  frame: ImageFrame,
  pending?: Stroke | ImageComment,
  size: ImageSize = frame,
) {
  if (frame.mask && !base) throw new Error('无法应用背景，请撤销后重试');
  const ctx = context(canvas, size);
  ctx.clearRect(0, 0, size.width, size.height);
  ctx.imageSmoothingQuality = size.width === frame.width ? 'high' : 'medium';
  ctx.drawImage(base ?? image, 0, 0, size.width, size.height);
  ctx.save();
  const draw = (mark: Stroke | Caption | ImageComment, index = frame.comments.length) => {
    ctx.setTransform(size.width / mark.size.width, 0, 0, size.height / mark.size.height, 0, 0);
    if (!('kind' in mark)) comment(ctx, mark, index);
    else if (mark.kind === 'text') caption(ctx, mark);
    else stroke(ctx, mark);
  };
  frame.marks.forEach(draw);
  if (pending && 'kind' in pending) draw(pending);
  frame.comments.forEach(draw);
  if (pending && 'point' in pending) draw(pending);
  ctx.restore();
}
