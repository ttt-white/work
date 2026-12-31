/** Keep the focused option mounted even when the user scrolls it off screen. */
export function visibleRowIndexes(
  count: number,
  rowHeight: number,
  top: number,
  height: number,
  active: number,
  overscan: number,
) {
  const start = Math.min(count, Math.max(0, Math.floor(top / rowHeight) - overscan));
  const end = Math.min(count, Math.max(start, Math.ceil((top + height) / rowHeight) + overscan));
  const indexes = Array.from({ length: end - start }, (_, offset) => start + offset);
  if (active < 0 || active >= count || (active >= start && active < end)) return indexes;
  return active < start ? [active, ...indexes] : [...indexes, active];
}
