import type { KeyboardEvent } from 'react';

/** Anchor the same menu used by a secondary mouse click to its focused trigger. */
export function openKeyboardContextMenu(event: KeyboardEvent<HTMLElement>) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    event.repeat ||
    (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
  )
    return false;
  const rect = event.currentTarget.getBoundingClientRect();
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', {
      button: 2,
      bubbles: true,
      cancelable: true,
      clientX: rect.left + 8,
      clientY: rect.bottom,
    }),
  );
  return true;
}
