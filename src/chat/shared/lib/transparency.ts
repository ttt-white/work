// Some WebKit hosts match neither the positive nor the negated media query.
// Only an explicit request for less transparency should disable the material.
export function observeTransparency(onChange?: (reduced: boolean) => void) {
  const query = window.matchMedia('(prefers-reduced-transparency: reduce)');
  const root = document.documentElement;
  const sync = () => {
    root.toggleAttribute('data-work-opaque', query.matches);
    onChange?.(query.matches);
  };
  sync();
  query.addEventListener('change', sync);
  return () => {
    query.removeEventListener('change', sync);
    root.removeAttribute('data-work-opaque');
  };
}
