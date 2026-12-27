import { useRef } from 'react';
// Start inside the right edge. Leave the native navigation edge and all
// horizontal editors, terminal gestures and scrollable diffs alone.
export function useSwipeBack(back: () => void) {
  const start = useRef<{ x: number; y: number; time: number } | null>(null);
  return {
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => {
      start.current = null;
      const point = e.touches[0];
      if (!point || e.touches.length !== 1 || e.currentTarget.getBoundingClientRect().right - point.clientX > 44) return;
      if (
        e.target instanceof Element &&
        e.target.closest('input,textarea,select,pre,.terminal-screen,.terminal-keys,[contenteditable]')
      )
        return;
      start.current = { x: point.clientX, y: point.clientY, time: e.timeStamp };
    },
    onTouchCancel: () => {
      start.current = null;
    },
    onTouchEnd: (e: React.TouchEvent<HTMLElement>) => {
      const origin = start.current,
        point = e.changedTouches[0];
      start.current = null;
      if (!origin || !point || e.timeStamp - origin.time > 600) return;
      if (origin.x - point.clientX >= 76 && Math.abs(point.clientY - origin.y) < 36) {
        e.stopPropagation();
        back();
      }
    },
  };
}
