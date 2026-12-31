import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { cn } from '@/lib/class-names';
import { imageCanvas, naturalSize, pinLocation, pngData, renderImage } from '../lib/image-render';
import {
  previewSize,
  sourcePoint,
  type Caption,
  type ImageComment,
  type ImageFrame,
  type ImageTool,
  type Point,
  type Shape,
  type Stroke,
} from '../lib/image-edits';
import type { useImageStage } from '../lib/use-image-stage';

export type LabelDraft = { comment: ImageComment; index?: number } | Omit<Caption, 'color' | 'kind'>;

type Props = {
  image: HTMLImageElement;
  name: string;
  stageView: ReturnType<typeof useImageStage>;
  exportRef: RefObject<(() => string) | null>;
  frame: ImageFrame;
  tool: ImageTool | null;
  color: string;
  shape: Shape;
  width: number;
  commit: (frame: ImageFrame) => void;
  label: LabelDraft | null;
  setLabel: (draft: LabelDraft) => void;
  sample: (point: Point) => void;
  onClose: () => void;
  onError: (text: string) => void;
};

type Drag = { id: number; start: Point } & (
  { type: 'pan'; x: number; y: number } | { type: 'draw'; mark: Stroke } | { type: 'comment'; mark: ImageComment }
);

function pendingLabel(draft: LabelDraft | null, color: string) {
  if (!draft) return;
  if ('comment' in draft) return draft.index === undefined ? draft.comment : undefined;
  return { kind: 'text' as const, ...draft, color };
}

export function ImageCanvas({
  image,
  name,
  stageView,
  exportRef,
  frame,
  tool,
  color,
  shape,
  width,
  commit,
  label,
  setLabel,
  sample,
  onClose,
  onError,
}: Props) {
  const { stage, view, fit, pan, zoom, reset, manual } = stageView;
  const source = naturalSize(image);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rendered = useRef<ImageFrame | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const base = useRef<HTMLCanvasElement | null>(null);
  const raf = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState<Point | null>(null);
  const backdrop = useRef(false);
  useImperativeHandle(
    exportRef,
    () => () => {
      const target = canvas.current;
      if (!target || rendered.current !== frame || drag.current || label) throw new Error('请先完成当前编辑，或撤销后重试');
      if (target.width === frame.width && target.height === frame.height) return pngData(target);
      const full = document.createElement('canvas');
      try {
        renderImage(full, image, base.current, frame);
        return pngData(full);
      } finally {
        full.width = full.height = 0;
      }
    },
    [frame, image, label],
  );
  const paint = useCallback(() => {
    const target = canvas.current;
    rendered.current = null;
    if (!target) return;
    const pending = drag.current;
    const preview = pendingLabel(label, color);
    try {
      const editing = preview && 'kind' in preview ? { ...frame, marks: [...frame.marks, preview] } : frame;
      renderImage(
        target,
        image,
        base.current,
        editing,
        pending && 'mark' in pending ? pending.mark : preview && 'radius' in preview ? preview : undefined,
        previewSize(frame),
      );
      rendered.current = frame;
    } catch (error) {
      onError(error instanceof Error ? error.message : '图片尺寸超过当前设备限制，请撤销或缩小图片');
    }
  }, [frame, image, label, color, onError]);
  const paintNext = () => {
    if (!raf.current)
      raf.current = requestAnimationFrame(() => {
        raf.current = 0;
        paint();
      });
  };
  useLayoutEffect(() => {
    if (!frame.mask) return;
    try {
      base.current = imageCanvas(image, frame.mask).canvas;
    } catch {
      onError('无法应用背景，请撤销后重试');
    }
    return () => {
      if (base.current) base.current.width = base.current.height = 0;
      base.current = null;
    };
  }, [image, frame.mask, onError]);
  useLayoutEffect(() => {
    paint();
    return () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [paint, tool]);

  const editing = !!(
    frame.marks.length ||
    frame.comments.length ||
    frame.mask ||
    frame.width !== source.width ||
    frame.height !== source.height ||
    label
  );
  const drawable = tool === 'draw' || tool === 'comment' || tool === 'erase';
  const size = { width: frame.width, height: frame.height };
  const point = (event: PointerEvent, dimensions = size) =>
    sourcePoint({ x: event.clientX, y: event.clientY }, surface.current!.getBoundingClientRect(), dimensions);
  const pixels = (value: number) => value / view.scale;
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return;
    const canPan = event.button === 1 || event.altKey || (!drawable && tool !== 'remove');
    if (label && !canPan) return;
    const id = event.pointerId;
    if (canPan) {
      if (view.scale <= fit) return;
      drag.current = { id, type: 'pan', start: { x: event.clientX, y: event.clientY }, x: view.x, y: view.y };
      setDragging(true);
    } else {
      if (tool === 'remove') {
        sample(point(event, source));
        return;
      }
      const start = point(event);
      if (tool === 'comment') {
        const index = frame.comments.findIndex((comment) => {
          const center = pinLocation(comment);
          const dx = (start.x * comment.size.width) / size.width - center.x;
          const dy = (start.y * comment.size.height) / size.height - center.y;
          return Math.hypot(dx, dy) <= comment.radius;
        });
        if (index >= 0) {
          setLabel({ index, comment: frame.comments[index]! });
          return;
        }
        const radius = Math.min(pixels(13), Math.min(size.width, size.height) / 5);
        drag.current = { id, type: 'comment', start, mark: { size, point: start, text: '', radius } };
      } else if (tool === 'draw' && shape === 'text') {
        setLabel({ size, point: start, text: '', width: pixels(width) });
        return;
      } else {
        const kind = tool === 'erase' ? 'erase' : shape;
        if (kind === 'text') return;
        drag.current = { id, type: 'draw', start, mark: { kind, size, points: [start], width: pixels(width), color } };
      }
      paintNext();
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(id);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (tool === 'erase' && event.pointerType !== 'touch') setHover({ x: event.clientX, y: event.clientY });
    if (!current || current.id !== event.pointerId) return;
    if (current.type === 'pan') {
      pan({ scale: view.scale, x: current.x + event.clientX - current.start.x, y: current.y + event.clientY - current.start.y });
      return;
    }
    const end = point(event);
    if (current.type === 'comment') {
      if (Math.hypot(end.x - current.start.x, end.y - current.start.y) > pixels(5)) current.mark.end = end;
      else delete current.mark.end;
    } else {
      const { points, kind } = current.mark;
      if (kind === 'pen' || kind === 'erase') {
        const last = points.at(-1)!;
        if (last.x !== end.x || last.y !== end.y) points.push(end);
      } else points[1] = end;
    }
    paintNext();
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    if (event.type === 'pointerup') move(event);
    drag.current = null;
    setDragging(false);
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    if (event.type !== 'pointerup') {
      paint();
      return;
    }
    if (current.type === 'draw') {
      const { kind, points } = current.mark;
      if (
        kind !== 'pen' &&
        kind !== 'erase' &&
        Math.hypot(points[1]!.x - current.start.x, points[1]!.y - current.start.y) < pixels(2)
      )
        paint();
      else commit({ ...frame, marks: [...frame.marks, current.mark] });
    } else if (current.type === 'comment') setLabel({ comment: current.mark });
  };

  return (
    <div
      ref={stage}
      data-image-stage=""
      className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden select-none"
      onPointerDown={(event) => {
        backdrop.current = event.button === 0 && event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdrop.current && event.target === event.currentTarget) onClose();
        backdrop.current = false;
      }}
    >
      <div
        ref={surface}
        data-image-surface=""
        className={cn(
          'relative shrink-0 overflow-hidden rounded-sm shadow-md ring-1 ring-black/10',
          dragging
            ? 'cursor-grabbing'
            : drawable || tool === 'remove'
              ? 'cursor-crosshair'
              : view.scale > fit
                ? 'cursor-grab'
                : 'cursor-zoom-in',
        )}
        style={{
          width: frame.width * view.scale,
          height: frame.height * view.scale,
          transform: 'translate(' + view.x + 'px,' + view.y + 'px)',
          backgroundImage: 'conic-gradient(var(--muted) 25%, var(--background) 0 50%, var(--muted) 0 75%, var(--background) 0)',
          backgroundSize: '20px 20px',
        }}
        onDoubleClick={() => {
          if (!tool) {
            if (manual) reset();
            else zoom(view.scale === 1 ? 2 : 1);
          }
        }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onPointerLeave={() => setHover(null)}
      >
        <img
          src={image.src}
          crossOrigin={image.crossOrigin === 'anonymous' ? 'anonymous' : undefined}
          referrerPolicy="no-referrer"
          draggable={false}
          alt={name}
          data-preview-scale={view.scale}
          className={cn('pointer-events-none size-full max-w-none', (editing || drawable) && 'hidden')}
        />
        {(editing || drawable) && (
          <canvas
            ref={canvas}
            aria-label={name}
            role="img"
            data-preview-scale={view.scale}
            className="pointer-events-none size-full"
          />
        )}
      </div>
      {tool === 'erase' && hover && (
        <div
          className="pointer-events-none fixed -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-white/10 ring-1 ring-black/70"
          style={{ left: hover.x, top: hover.y, width, height: width }}
        />
      )}
    </div>
  );
}
