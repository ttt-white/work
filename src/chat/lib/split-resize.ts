export const minSplitRatio = 0.15;
export const maxSplitRatio = 0.85;

// A saved layout can predate the current limits. Moving the handle back
// towards the centre must not jump to the new limit on the first pixel.
export function constrainSplitRatio(value: number, current: number) {
  if (!Number.isFinite(value)) return current;
  return Math.min(Math.max(maxSplitRatio, current), Math.max(Math.min(minSplitRatio, current), value));
}

export function keyboardSplitRatio(event: KeyboardEvent, row: boolean, current: number) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey)
    return null;
  const step = event.shiftKey ? 0.1 : 0.02;
  if (event.key === (row ? 'ArrowLeft' : 'ArrowUp')) return constrainSplitRatio(current - step, current);
  if (event.key === (row ? 'ArrowRight' : 'ArrowDown')) return constrainSplitRatio(current + step, current);
  if (event.key === 'Home') return Math.min(current, minSplitRatio);
  if (event.key === 'End') return Math.max(current, maxSplitRatio);
  return null;
}

export type SplitAxis = { start: number; size: number; pointer: number };

export function draggedSplitRatio(ratio: number, origin: SplitAxis, current: SplitAxis) {
  if (current.size <= 0 || origin.size <= 0) return null;
  const delta = current.pointer - origin.pointer + (origin.start - current.start);
  const next = origin.size === current.size ? ratio + delta / current.size : (ratio * origin.size + delta) / current.size;
  return constrainSplitRatio(next, ratio);
}
