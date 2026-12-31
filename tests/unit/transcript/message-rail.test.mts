import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';

import {
  advanceRailWheel,
  railCapacity,
  railIndexAt,
  railOverview,
  railWheelSteps,
  railY,
} from '../../../src/chat/features/transcript/lib/message-rail.ts';

test('long rails sample the whole transcript and retain selected and focused prompts', () => {
  const ticks = railOverview(137, 20, [6, 45]);
  equal(ticks.length, 20);
  deepEqual(
    ticks,
    [...new Set(ticks)].sort((a, b) => a - b),
  );
  deepEqual([ticks[0], ticks.at(-1)], [0, 136]);
  ok(ticks.includes(6) && ticks.includes(45));
  deepEqual(railOverview(0, 20, []), []);
  deepEqual(railOverview(1, 20, []), [0]);
  equal(railCapacity(100), 6);
  equal(railCapacity(800), 20);
  equal(railY(0, 20), 0);
  equal(railY(20, 20), 220);
});

test('trackpad input moves immediately, retains fractions, reverses and clamps', () => {
  const nudge = advanceRailWheel(0, 0, 5, 0.01, 10);
  deepEqual(nudge, { index: 6, direction: 1, position: 6, fraction: 0 });
  const partial = advanceRailWheel(nudge.position, nudge.direction, nudge.index, 0.3, 10);
  equal(partial.index, 6);
  ok(partial.fraction > 0);
  const next = advanceRailWheel(partial.position, partial.direction, partial.index, 0.3, 10);
  equal(next.index, 7);
  equal(advanceRailWheel(next.position, next.direction, next.index, -0.01, 10).index, 6);
  equal(advanceRailWheel(1, -1, 1, -120, 10).index, 0);
  equal(advanceRailWheel(8, 1, 8, 120, 10).index, 9);
});

test('line wheels, page wheels, and pixel scrolling normalize separately', () => {
  const steps = (deltaY: number, deltaMode: number, wheelDeltaY?: number) =>
    railWheelSteps({ deltaY, deltaMode, wheelDeltaY } as WheelEvent, 20);
  equal(steps(4, 0), 4 / 48);
  equal(steps(4, 0, -120), 1);
  equal(steps(-1, 1), -1);
  equal(steps(1, 2), 20);
});

test('fold lookup does not walk a long history', () => {
  let lookups = 0;
  const index = railIndexAt(
    2000,
    (i) => {
      lookups++;
      return i * 70;
    },
    6013,
  );
  equal(index, 85);
  ok(lookups <= 11);
  equal(
    railIndexAt(1, () => 100, 10),
    0,
  );
});
