// Keep pointer movement out of React. Listen for movement only on the current
// control, coalesce samples and paint one small highlight per display frame.
const target =
  '.app-rail-button, .app-right-activity-btn, .app-sidebar-icon-btn, .app-right-toolbar-btn, .sidebar-toggle, [data-settings-nav], [data-variant="chat-tool"], [data-size="icon-toolbar"], .app-status-btn';

export function observeControlReflection() {
  const motion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  const contrast = matchMedia('(prefers-contrast: more), (forced-colors: active), (prefers-reduced-transparency: reduce)');
  let control: HTMLElement | null = null;
  let frame = 0,
    x = 0,
    y = 0;
  const paint = () => {
    frame = 0;
    if (!control?.isConnected) return clear();
    const box = control.getBoundingClientRect();
    control.style.setProperty('--reflection-at', Math.round(x - box.left) + 'px ' + Math.round((y - box.top) * 0.42) + 'px');
  };
  const move = (event: PointerEvent) => {
    if (event.buttons || event.pointerType === 'touch') return;
    x = event.clientX;
    y = event.clientY;
    frame ||= requestAnimationFrame(paint);
  };
  function clear() {
    if (!control) return;
    cancelAnimationFrame(frame);
    frame = 0;
    control.style.removeProperty('--reflection-at');
    control.removeEventListener('pointermove', move);
    control.removeEventListener('pointerleave', clear);
    control = null;
  }
  const enter = (event: PointerEvent) => {
    if (event.buttons || event.pointerType === 'touch' || !(event.target instanceof Element)) return;
    const next = event.target.closest<HTMLElement>(target);
    if (next === control) return;
    clear();
    if (!next || next.matches(':disabled, [aria-disabled="true"], [data-dragging]')) return;
    control = next;
    next.addEventListener('pointermove', move, { passive: true });
    next.addEventListener('pointerleave', clear);
    move(event);
  };
  const detach = () => {
    clear();
    document.removeEventListener('pointerover', enter);
    window.removeEventListener('blur', clear);
  };
  const sync = () => {
    detach();
    if (!motion.matches || contrast.matches || !getComputedStyle(document.documentElement).getPropertyValue('--glass-gleam'))
      return;
    document.addEventListener('pointerover', enter, { passive: true });
    window.addEventListener('blur', clear);
  };
  sync();
  motion.addEventListener('change', sync);
  contrast.addEventListener('change', sync);
  return () => {
    motion.removeEventListener('change', sync);
    contrast.removeEventListener('change', sync);
    detach();
  };
}
