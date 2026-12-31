import assert from 'node:assert/strict';
import test from 'node:test';
import { constrainSplitRatio, draggedSplitRatio, keyboardSplitRatio } from '../../../src/chat/shared/lib/split-resize.ts';

test('both axes implement Home, End, arrow and Shift+arrow without stealing app or IME keys', () => {
  for (const row of [true, false]) {
    const back = row ? 'ArrowLeft' : 'ArrowUp';
    const forward = row ? 'ArrowRight' : 'ArrowDown';
    const resize = (key: string, flags: Partial<KeyboardEvent> = {}) =>
      keyboardSplitRatio({ key, ...flags } as KeyboardEvent, row, 0.5);
    assert.equal(resize('Home'), 0.15);
    assert.equal(resize('End'), 0.85);
    assert.equal(resize(back), 0.48);
    assert.equal(resize(forward), 0.52);
    assert.equal(resize(back, { shiftKey: true }), 0.4);
    assert.equal(resize(forward, { shiftKey: true }), 0.6);
    assert.equal(resize(row ? 'ArrowUp' : 'ArrowLeft'), null);
    for (const flags of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { isComposing: true },
      { keyCode: 229 },
      { defaultPrevented: true },
    ])
      assert.equal(resize(forward, flags), null);
  }
});

test('drag keeps the original grab offset when a nested pane moves or changes size', () => {
  const origin = { start: 120, size: 400, pointer: 325 };
  assert.equal(draggedSplitRatio(0.5, origin, origin), 0.5);
  assert.equal(draggedSplitRatio(0.5, origin, { ...origin, pointer: 365 }), 0.6);
  assert.equal(draggedSplitRatio(0.5, origin, { start: 140, size: 300, pointer: 325 }), 0.6);
  assert.equal(draggedSplitRatio(0.5, origin, { ...origin, size: 0 }), null);
  assert.equal(draggedSplitRatio(0.5, origin, { ...origin, pointer: 0 }), 0.15);
  assert.equal(draggedSplitRatio(0.5, origin, { ...origin, pointer: 1000 }), 0.85);
});

test('a previously narrower pane is only allowed to move back inside the limits', () => {
  assert.equal(constrainSplitRatio(0, 0.12), 0.12);
  assert.equal(constrainSplitRatio(0.14, 0.12), 0.14);
  assert.equal(constrainSplitRatio(0.14, 0.2), 0.15);
  assert.equal(constrainSplitRatio(0.9, 0.88), 0.88);
  assert.equal(constrainSplitRatio(Number.NaN, 0.5), 0.5);
});
