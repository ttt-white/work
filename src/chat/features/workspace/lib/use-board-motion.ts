import { useLayoutEffect, useRef, type RefObject } from 'react';

// Remember cards by Git identity so a move between columns can animate even
// when React mounts the card under a different column.
export function useBoardMotion(surface: RefObject<HTMLElement | null>, layout: string) {
  const positions = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const next = new Map<string, DOMRect>();
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const card of surface.current?.querySelectorAll<HTMLElement>('[data-workspace-board-card-id]') ?? []) {
      const id = card.dataset['workspaceBoardCardId']!;
      const before = positions.current.get(id);
      for (const animation of card.getAnimations()) if (animation.id === 'board-layout') animation.cancel();
      const after = card.getBoundingClientRect();
      next.set(id, after);
      if (!reduced && before && (Math.abs(before.x - after.x) > 1 || Math.abs(before.y - after.y) > 1)) {
        card.animate(
          [{ transform: `translate(${before.x - after.x}px, ${before.y - after.y}px)` }, { transform: 'translate(0, 0)' }],
          { id: 'board-layout', duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' },
        );
      }
    }
    positions.current = next;
  }, [surface, layout]);
  return (ids: string[], rect: DOMRect) => {
    for (const id of ids) positions.current.set(id, rect);
  };
}
