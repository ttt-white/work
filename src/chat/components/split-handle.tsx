import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { draggedSplitRatio, keyboardSplitRatio, maxSplitRatio, minSplitRatio, type SplitAxis } from '@/chat/lib/split-resize';
import type { TerminalDivider } from '@/chat/lib/terminal-layout';

type Props = {
  direction: 'row' | 'column';
  ratio: number;
  onResize: (value: number) => void;
  terminal?: TerminalDivider;
};

export function SplitHandle({ direction, ratio, onResize, terminal }: Props) {
  const row = direction === 'row';
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; origin: SplitAxis; ratio: number; moved: boolean } | null>(null);
  const stop = () => {
    drag.current = null;
    setDragging(false);
  };
  useEffect(() => {
    if (!dragging) return;
    const hide = () => {
      if (document.hidden) stop();
    };
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [dragging]);

  // Terminal panes are positioned in a single host so existing PTYs never
  // remount. Measure just the affected subtree, even if the host moves.
  const measure = (event: PointerEvent<HTMLDivElement>): SplitAxis => {
    const handle = event.currentTarget;
    const parent = handle.parentElement!.getBoundingClientRect();
    const start = row ? parent.left : parent.top;
    const size = row ? parent.width : parent.height;
    const pointer = row ? event.clientX : event.clientY;
    if (terminal) {
      return {
        start: start + (size * (row ? terminal.x : terminal.y)) / 100,
        size: (size * (row ? terminal.width : terminal.height)) / 100,
        pointer,
      };
    }
    return { start, size: size - (row ? handle.offsetWidth : handle.offsetHeight), pointer };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || event.pointerId !== start.pointerId) return;
    const next = draggedSplitRatio(start.ratio, start.origin, measure(event));
    start.moved = true;
    if (next !== null && next !== ratio) onResize(next);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerId === drag.current?.pointerId) stop();
  };
  const percent = Math.round(ratio * 100);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={terminal ? '调整终端窗格大小' : '调整分割大小'}
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-valuemin={Math.min(percent, minSplitRatio * 100)}
      aria-valuemax={Math.max(percent, maxSplitRatio * 100)}
      aria-valuenow={percent}
      aria-valuetext={percent + '%'}
      data-direction={direction}
      data-dragging={dragging || undefined}
      className={
        terminal
          ? 'group absolute z-10 touch-none outline-none select-none ' +
            (row ? 'w-2 -translate-x-1/2 cursor-col-resize' : 'h-2 -translate-y-1/2 cursor-row-resize')
          : 'workbench-split-handle select-none'
      }
      style={
        terminal &&
        (row
          ? { left: terminal.x + terminal.width * ratio + '%', top: terminal.y + '%', height: terminal.height + '%' }
          : { left: terminal.x + '%', top: terminal.y + terminal.height * ratio + '%', width: terminal.width + '%' })
      }
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || (drag.current && drag.current.pointerId !== event.pointerId)) return;
        event.preventDefault();
        event.currentTarget.blur();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, origin: measure(event), ratio, moved: false };
        setDragging(true);
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        if (drag.current?.moved) move(event);
        finish(event);
      }}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={() => onResize(0.5)}
      onKeyDown={(event) => {
        if (drag.current) return;
        const next = keyboardSplitRatio(event.nativeEvent, row, ratio);
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (next !== ratio) onResize(next);
      }}
    >
      {terminal && (
        <div
          aria-hidden="true"
          className={
            'bg-border/90 group-hover:bg-ring group-focus-visible:bg-ring group-data-dragging:bg-ring pointer-events-none absolute ' +
            (row ? 'inset-y-0 left-1/2 w-[2px] -translate-x-1/2' : 'inset-x-0 top-1/2 h-[2px] -translate-y-1/2')
          }
        />
      )}
    </div>
  );
}
