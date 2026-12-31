import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

// Keep native selection and accessibility for short directories. For long
// lists measure each rendered row so larger system fonts do not overlap.
export function MobileList<T>({
  items,
  scroll,
  children,
  label,
  height,
}: {
  items: T[];
  scroll: RefObject<HTMLDivElement | null>;
  children: (item: T, index: number) => ReactNode;
  label: string;
  height: number;
}) {
  const virtual = items.length > 80;
  const rows = useVirtualizer({
    count: items.length,
    enabled: virtual,
    getScrollElement: () => scroll.current,
    estimateSize: () => height,
    overscan: 6,
  });
  if (!virtual)
    return (
      <div className="divide-y" role="group" aria-label={label}>
        {items.map(children)}
      </div>
    );
  return (
    <div role="group" aria-label={label} className="relative" style={{ height: rows.getTotalSize() }}>
      {rows.getVirtualItems().map((row) => (
        <div
          key={row.key}
          data-index={row.index}
          ref={rows.measureElement}
          className="absolute top-0 left-0 w-full border-b"
          style={{ transform: 'translateY(' + row.start + 'px)' }}
        >
          {children(items[row.index]!, row.index)}
        </div>
      ))}
    </div>
  );
}

export function useLongPress<T>(show: (item: T) => void) {
  const touch = useRef<{ target: EventTarget; timer: number; x: number; y: number; opened: boolean } | null>(null);
  const cancel = () => {
    if (touch.current) window.clearTimeout(touch.current.timer);
    touch.current = null;
  };
  useEffect(() => () => cancel(), []);
  return (item: T) => ({
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      if (touch.current?.opened) return;
      if (touch.current) {
        window.clearTimeout(touch.current.timer);
        touch.current.opened = true;
      }
      show(item);
    },
    onTouchStart: (e: React.TouchEvent) => {
      cancel();
      const point = e.touches[0];
      if (!point || e.touches.length !== 1) return;
      const start = { target: e.currentTarget, x: point.clientX, y: point.clientY, opened: false, timer: 0 };
      start.timer = window.setTimeout(() => {
        start.opened = true;
        show(item);
      }, 520);
      touch.current = start;
    },
    onTouchMove: (e: React.TouchEvent) => {
      const point = e.touches[0],
        start = touch.current;
      if (!point || !start || Math.hypot(point.clientX - start.x, point.clientY - start.y) > 8) cancel();
    },
    onTouchEnd: () => {
      if (!touch.current?.opened) cancel();
      else touch.current.timer = window.setTimeout(cancel, 450);
    },
    onTouchCancel: cancel,
    onClickCapture: (e: React.MouseEvent) => {
      if (touch.current?.opened && touch.current.target === e.currentTarget) {
        e.stopPropagation();
        e.preventDefault();
      }
      cancel();
    },
  });
}
