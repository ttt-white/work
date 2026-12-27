import { useLayoutEffect, useRef } from 'react';

// Only a user opening a row or a section requests scrolling. A virtual row remount
// or returning from the explorer must leave the current reading position alone.
export function useVaultReveal() {
  const pending = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const target = pending.current;
    if (!target) return;
    pending.current = null;
    const list = target.closest<HTMLElement>('.orca-vault-body');
    if (!list) return;
    const viewport = list.getBoundingClientRect();
    const bounds = target.getBoundingClientRect();
    const header = list.querySelector<HTMLElement>('.orca-vault-group-header')?.offsetHeight ?? 0;
    // For content taller than the viewport, keep its heading and collapse control visible.
    const spaceAbove = bounds.top - viewport.top - header;
    const clipped = bounds.bottom - viewport.bottom;
    list.scrollTop += Math.min(spaceAbove, Math.max(0, clipped));
  });
  return (target: HTMLElement | null) => {
    pending.current = target;
  };
}
