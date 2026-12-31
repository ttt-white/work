import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';

type RailPointer = PointerEvent<HTMLButtonElement>;
type Press = {
  pointerId: number;
  x: number;
  y: number;
  source: HTMLButtonElement;
  buttons: HTMLButtonElement[];
  rail: DOMRect;
  origin: number;
  horizontal: boolean;
  step: number;
  from: number;
};

// Hit-test the original slots. The buttons themselves move under the pointer.
function targetIndex({ origin, step, buttons }: Press, position: number) {
  return Math.max(0, Math.min(buttons.length - 1, Math.floor((position - origin) / step)));
}

export function useRailReorder<T extends string = string>(move: (from: T, to: T) => void, horizontal = false) {
  const axis = horizontal ? 'left' : 'top';
  const transform = (offset: number) => (horizontal ? 'translateX(' : 'translateY(') + offset + 'px)';
  const press = useRef<Press | null>(null);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<{ from: number; to: number; step: number }>();
  const settling = useRef(new Map<HTMLElement, number>());

  const finish = useCallback(() => {
    const current = press.current;
    if (!current) return;
    press.current = null;
    suppressClick.current = true;
    if (current.horizontal === horizontal && current.source.style.translate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const button of current.buttons) settling.current.set(button, button.getBoundingClientRect()[axis]);
    }
    current.source.style.translate = '';
    setDrag(undefined);
  }, [horizontal, axis]);

  // Finish any in-flight preview from its actual screen position after React
  // has committed the new order (or restored the old one on cancel).
  useLayoutEffect(() => {
    if (drag) {
      // A resize or a plugin refresh can remove a button and its pointer capture.
      const current = press.current;
      if (current && (current.horizontal !== horizontal || current.buttons.some((button) => !button.isConnected))) finish();
      return;
    }
    for (const [button, position] of settling.current) {
      const delta = position - button.getBoundingClientRect()[axis];
      if (button.isConnected && Math.abs(delta) > 0.5) {
        button.animate([{ transform: transform(delta) }, { transform: transform(0) }], {
          id: 'rail-settle',
          duration: 165,
          easing: 'cubic-bezier(.2,.8,.2,1)',
        });
      }
    }
    settling.current.clear();
  });

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || !press.current) return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', finish);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', finish);
    };
  }, [finish]);

  return (id: T, index: number) => {
    const moving = drag?.from === index;
    let shift = 0;
    if (drag && index > drag.from && index <= drag.to) shift = -drag.step;
    if (drag && index < drag.from && index >= drag.to) shift = drag.step;
    return {
      'data-rail-sortable': id,
      'data-dragging': moving || undefined,
      'data-shifting': (!!drag && !moving) || undefined,
      style: shift ? { transform: transform(shift) } : undefined,
      onPointerDown(event: RailPointer) {
        if (!event.isPrimary || event.button !== 0 || event.ctrlKey) return;
        suppressClick.current = false;
        const source = event.currentTarget;
        const rail = source.closest('[role=toolbar], [role=tablist]');
        if (!rail) return;
        const buttons = Array.from(rail.querySelectorAll<HTMLButtonElement>('[data-rail-sortable]'));
        const [first, second] = buttons;
        if (!first || !second) return;
        for (const button of buttons) {
          for (const anim of button.getAnimations()) if (anim.id === 'rail-settle') anim.cancel();
        }
        const rect = first.getBoundingClientRect();
        const step = second.getBoundingClientRect()[axis] - rect[axis];
        if (step <= 0) return;
        press.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          source,
          buttons,
          rail: rail.getBoundingClientRect(),
          horizontal,
          origin: rect[axis] - (step - (horizontal ? rect.width : rect.height)) / 2,
          step,
          from: index,
        };
        source.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: RailPointer) {
        const start = press.current;
        if (!start || start.pointerId !== event.pointerId) return;
        const delta = horizontal ? event.clientX - start.x : event.clientY - start.y;
        const { from, step, buttons } = start;
        const to = targetIndex(start, horizontal ? event.clientX : event.clientY);
        // Only commit to a drag after crossing into another slot along the sorting axis.
        if (!suppressClick.current && (to === from || Math.abs(delta) < 8)) return;
        suppressClick.current = true;
        const offset = Math.max(-from * step, Math.min(delta, (buttons.length - 1 - from) * step));
        start.source.style.translate = horizontal ? offset + 'px 0' : '0 ' + offset + 'px';
        setDrag((prev) => (prev?.to === to ? prev : { from, to, step }));
      },
      onPointerUp(event: RailPointer) {
        const start = press.current;
        if (!start || start.pointerId !== event.pointerId) return;
        if (!suppressClick.current) {
          // Pointer capture also sends releases outside the button back to it.
          suppressClick.current = !start.source.contains(document.elementFromPoint(event.clientX, event.clientY));
          press.current = null;
          return;
        }
        const { buttons, rail, origin, step } = start;
        const { clientX: x, clientY: y } = event;
        const position = horizontal ? x : y;
        const target = buttons[targetIndex(start, position)];
        finish();
        if (x < rail.left || x > rail.right || y < rail.top || y > rail.bottom || position < origin || position >= origin + step * buttons.length) return;
        const to = target?.dataset['railSortable'] as T | undefined;
        if (to && to !== id && target?.isConnected) move(id, to);
      },
      onLostPointerCapture(event: RailPointer) {
        if (press.current?.pointerId === event.pointerId) finish();
      },
      onPointerCancel(event: RailPointer) {
        if (press.current?.pointerId === event.pointerId) finish();
      },
      onClickCapture(event: MouseEvent) {
        if (suppressClick.current && event.detail) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
    };
  };
}
