export const RAIL_IDLE_MS = 120;
export const RAIL_MIN_WIDTH = 512;
export const RAIL_PITCH = 11;

export function railCapacity(height: number): number {
  return Math.min(20, Math.max(3, Math.floor((height * 0.7) / RAIL_PITCH)));
}

export function railY(slot: number, count: number): number {
  const halfArc = 1.06;
  const halfHeight = (count * RAIL_PITCH) / 2;
  return halfHeight * (1 + Math.sin(((slot * 2) / count - 1) * halfArc) / Math.sin(halfArc));
}

export function railDepth(slot: number, count: number): number {
  return Math.cos((((slot + 0.5) * 2) / count - 1) * 1.06);
}

/** Sample the whole conversation, keeping the ends and any active / focused slot. */
export function railOverview(count: number, capacity: number, keep: number[]): number[] {
  const size = Math.min(count, capacity);
  if (size < 2) return size === 1 ? [0] : [];
  const pinned = new Set([0, count - 1, ...keep.filter((index) => index > 0 && index < count - 1)]);
  const sampled = new Set(Array.from({ length: size }, (_, slot) => Math.round((slot * (count - 1)) / (size - 1))));
  for (const index of pinned) {
    if (sampled.has(index)) continue;
    let nearest: number | undefined;
    for (const candidate of sampled) {
      if (!pinned.has(candidate) && (nearest === undefined || Math.abs(candidate - index) < Math.abs(nearest - index))) {
        nearest = candidate;
      }
    }
    if (nearest !== undefined) {
      sampled.delete(nearest);
      sampled.add(index);
    }
  }
  return [...sampled].sort((a, b) => a - b);
}

export function railWheelSteps(event: WheelEvent, pageSize: number): number {
  const { deltaMode, deltaY } = event;
  if (deltaMode === 2) return deltaY * pageSize;
  if (deltaMode === 1) return Math.sign(deltaY) * Math.max(1, Math.round(Math.abs(deltaY) / 3));
  const native = event as WheelEvent & { wheelDeltaY?: number };
  const notches = Math.abs(native.wheelDeltaY ?? 0) / 120;
  return notches > 0 && Number.isInteger(notches) ? Math.sign(deltaY) * notches : deltaY / 48;
}

export function advanceRailWheel(position: number, previousDirection: number, index: number, steps: number, count: number) {
  const direction = Math.sign(steps);
  const start = direction !== previousDirection;
  const travel = start && Math.abs(steps) < 1 ? direction : steps;
  const next = Math.min(count - 1, Math.max(0, (start ? index : position) + travel));
  return { position: next, direction, index: Math.round(next), fraction: next - Math.round(next) };
}

/** At the fold, only O(log n) geometry reads are needed, not a DOM query per turn. */
export function railIndexAt(count: number, topAt: (index: number) => number, fold: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (topAt(middle) <= fold) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, low - 1);
}
