import type { PluginNativeBounds as Bounds, PluginNativeRect as NativeRect } from '../../../mygo';

// NSView is above the WebView. Give the host holes for floating controls and
// hide the whole surface while Work owns a modal interaction.
const modal = 'dialog[open],[role=alertdialog],[aria-modal=true],[data-slot=dialog-overlay],[data-slot=sheet-overlay]';
const floating = [
  '[data-radix-popper-content-wrapper]',
  '[role=menu]',
  '[role=dialog]',
  '[role=listbox]',
  '[data-slot=tooltip-content]',
  '[data-slot=popover-content]',
  '[data-work-navigation=floating]',
  '[data-app-rail-edge-lip]',
  '[data-workspace-board]',
  '.app-toast',
].join(',');

export function intersection(a: Bounds, b: Bounds): Bounds | null {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function measure(node: HTMLElement): NativeRect | null {
  if (document.hidden || !node.isConnected || node.closest('[hidden],[inert],[aria-hidden=true]')) return null;
  for (const dialog of document.querySelectorAll(modal)) if (dialog.getClientRects().length) return null;
  const box = intersection(node.getBoundingClientRect(), { x: 0, y: 0, width: innerWidth, height: innerHeight });
  if (!box || box.width < 1 || box.height < 1) return null;
  const occlusions: Bounds[] = [];
  for (const popup of document.querySelectorAll(floating)) {
    if (popup.parentElement?.closest(floating) || !popup.getClientRects().length) continue;
    const cut = intersection(box, popup.getBoundingClientRect());
    if (!cut) continue;
    if (occlusions.length >= 128 || (cut.width === box.width && cut.height === box.height)) return null;
    occlusions.push(cut);
  }
  return { ...box, occlusions };
}

export function observeNativeGeometry(node: HTMLElement, layout: (rect: NativeRect | null, focus?: boolean) => void) {
  let frame = 0;
  let previous = '';
  let animateUntil = 0;
  const events = new AbortController();
  function update(focus = false) {
    const rect = measure(node);
    const key = JSON.stringify(rect);
    if (!focus && previous === key) return;
    previous = key;
    layout(rect, focus);
  }
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame((time) => {
      frame = 0;
      update();
      if (time < animateUntil) schedule();
    });
  }
  const resize = new ResizeObserver(schedule);
  resize.observe(node);
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributeFilter: ['data-state', 'data-app-rail-auto-hide', 'hidden', 'inert', 'aria-hidden', 'open'],
  });
  const { signal } = events;
  window.addEventListener('resize', schedule, { signal });
  window.addEventListener('scroll', schedule, { signal, capture: true });
  document.addEventListener('visibilitychange', () => update(), { signal });
  node.addEventListener('focus', () => update(true), { signal });
  // Floating menus change transform without triggering ResizeObserver.
  const transition = (event: Event) => {
    if (!(event.target instanceof Element) || !event.target.closest(floating)) return;
    animateUntil = performance.now() + 500;
    schedule();
  };
  document.addEventListener('transitionrun', transition, { signal, capture: true });
  document.addEventListener('animationstart', transition, { signal, capture: true });
  schedule();
  return () => {
    events.abort();
    cancelAnimationFrame(frame);
    observer.disconnect();
    resize.disconnect();
  };
}
