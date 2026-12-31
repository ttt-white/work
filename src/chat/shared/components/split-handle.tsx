import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent } from 'react';
import { draggedSplitRatio, keyboardSplitRatio, maxSplitRatio, minSplitRatio, type SplitAxis } from '@/chat/shared/lib/split-resize';
import type { PaneDivider, PaneRect } from '@/chat/shared/lib/pane-grid';

export function dividerRect({ direction, x, y, width, height, ratio }: PaneDivider): Partial<PaneRect> {
  return direction === 'row' ? { x: x + width * ratio, y, height } : { x, y: y + height * ratio, width };
}

// Keep the committed position in CSS variables. During a drag only the
// rectangles that changed get an inline override, which can always be cleared.
export function gridPosition({ x, y, width, height }: Partial<PaneRect>): CSSProperties {
  return {
    '--pane-x': x === undefined ? undefined : x + '%',
    '--pane-y': y === undefined ? undefined : y + '%',
    '--pane-width': width === undefined ? undefined : width + '%',
    '--pane-height': height === undefined ? undefined : height + '%',
  } as CSSProperties;
}

type Props = {
  divider: PaneDivider;
  onResize: (id: string, value: number) => void;
  previewResize: (id: string, host: HTMLElement) => { update: (value: number) => void; clear: () => void };
};

type Gesture = { pointerId: number; move: (pointer: number) => void; stop: (pointer?: number) => void };

export function SplitHandle({ divider, onResize, previewResize }: Props) {
  const { id, direction, ratio } = divider;
  const row = direction === 'row';
  const drag = useRef<Gesture | null>(null);
  useLayoutEffect(() => () => drag.current?.stop(), [previewResize]);

  function start(event: PointerEvent<HTMLDivElement>) {
    const handle = event.currentTarget;
    const host = handle.parentElement;
    if (event.button !== 0 || !event.isPrimary || drag.current || !host) return;
    event.preventDefault();
    handle.blur();
    const { pointerId } = event;
    const coordinate = row ? event.clientX : event.clientY;
    const measure = () => {
      const box = host!.getBoundingClientRect();
      const start = row ? box.left : box.top;
      const size = row ? box.width : box.height;
      return {
        start: start + (size * (row ? divider.x : divider.y)) / 100,
        size: (size * (row ? divider.width : divider.height)) / 100,
      };
    };
    const origin: SplitAxis = { ...measure(), pointer: coordinate };
    if (!origin.size) return;
    handle.setPointerCapture(pointerId);
    handle.setAttribute('data-dragging', 'true');
    const preview = previewResize(id, host);
    let axis = origin;
    let pointer = coordinate;
    let applied = ratio;
    let moved = false;
    let frame = 0;

    function update() {
      frame = 0;
      const next = draggedSplitRatio(ratio, origin, { ...axis, pointer });
      if (next === null || next === applied) return;
      applied = next;
      preview.update(next);
      showRatio(next);
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }

    function showRatio(value: number) {
      const percent = Math.round(value * 100);
      handle.dataset['splitRatio'] = String(value);
      handle.setAttribute('aria-valuenow', String(percent));
      handle.setAttribute('aria-valuetext', percent + '%');
    }

    const observer = new ResizeObserver(() => {
      axis = { ...measure(), pointer };
      if (moved) schedule();
    });
    observer.observe(host);
    const cancel = () => stop();
    const hide = () => {
      if (document.hidden) stop();
    };
    const escape = (key: KeyboardEvent) => {
      if (key.key === 'Escape') stop();
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    document.addEventListener('visibilitychange', hide);

    function stop(final?: number) {
      drag.current = null;
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
      document.removeEventListener('visibilitychange', hide);
      handle.removeAttribute('data-dragging');
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      preview.clear();
      // If a different grid was committed during the drag, React has already
      // installed its ratio. Restore our original value only if it still owns it.
      if (handle.dataset['splitRatio'] === String(applied)) showRatio(ratio);
      const next = final !== undefined && moved ? draggedSplitRatio(ratio, origin, { ...measure(), pointer: final }) : null;
      if (next !== null && next !== ratio) onResize(id, next);
    }

    drag.current = {
      pointerId,
      move(next) {
        if (next === pointer) return;
        pointer = next;
        moved = true;
        schedule();
      },
      stop,
    };
  }

  const finish = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (event.pointerId === drag.current?.pointerId)
      drag.current.stop(commit ? (row ? event.clientX : event.clientY) : undefined);
  };
  const percent = Math.round(ratio * 100);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="调整分割大小"
      data-split-id={id}
      data-split-ratio={ratio}
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-valuemin={Math.min(percent, minSplitRatio * 100)}
      aria-valuemax={Math.max(percent, maxSplitRatio * 100)}
      aria-valuenow={percent}
      aria-valuetext={percent + '%'}
      data-direction={direction}
      className="workbench-split-handle touch-none outline-none select-none [--app-region:no-drag]"
      style={gridPosition(dividerRect(divider))}
      onPointerDown={start}
      onPointerMove={(event) => {
        if (event.pointerId === drag.current?.pointerId) drag.current.move(row ? event.clientX : event.clientY);
      }}
      onPointerUp={(event) => finish(event, true)}
      onPointerCancel={(event) => finish(event, false)}
      onLostPointerCapture={(event) => finish(event, false)}
      onDoubleClick={() => onResize(id, 0.5)}
      onKeyDown={(event) => {
        if (drag.current) return;
        const next = keyboardSplitRatio(event.nativeEvent, row, ratio);
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (next !== ratio) onResize(id, next);
      }}
    />
  );
}
