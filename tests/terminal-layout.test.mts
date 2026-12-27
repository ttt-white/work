import assert from 'node:assert/strict';
import test from 'node:test';
import {
  removeTerminalLayoutPane,
  resizeTerminalLayout,
  splitTerminalLayout,
  terminalLayoutPlacements,
  type TerminalLayout,
} from '../src/chat/lib/terminal-layout.ts';

test('splitting one terminal tab keeps its original leaf and nests children locally', () => {
  const source: TerminalLayout = { kind: 'pane', id: 'original' };
  const firstSplit = splitTerminalLayout(source, 'original', 'column', 'shell', 'top-bottom');
  assert(firstSplit.kind === 'split');
  assert.equal(firstSplit.first, source);
  const nested = splitTerminalLayout(firstSplit, 'shell', 'row', 'third', 'bottom-split');
  assert.deepEqual(terminalLayoutPlacements(nested).panes, [
    { id: 'original', x: 0, y: 0, width: 100, height: 50 },
    { id: 'shell', x: 0, y: 50, width: 50, height: 50 },
    { id: 'third', x: 50, y: 50, width: 50, height: 50 },
  ]);
  assert.equal(splitTerminalLayout(nested, 'unknown', 'row', 'new', 'unused'), nested);
});

test('resizing clamps the local split; closing a leaf preserves remaining identities', () => {
  const start: TerminalLayout = { kind: 'pane', id: 'source' };
  const first = splitTerminalLayout(start, 'source', 'row', 'left-sibling', 'a');
  const nested = splitTerminalLayout(first, 'left-sibling', 'column', 'bottom', 'b');
  assert.deepEqual(
    terminalLayoutPlacements(resizeTerminalLayout(nested, 'b', 0)).dividers.map((x) => [x.id, x.ratio]),
    [
      ['a', 0.5],
      ['b', 0.15],
    ],
  );
  const remaining = removeTerminalLayoutPane(nested, 'left-sibling');
  assert.deepEqual(
    terminalLayoutPlacements(remaining!).panes.map((x) => x.id),
    ['source', 'bottom'],
  );
  assert.equal(removeTerminalLayoutPane(remaining!, 'bottom'), start);
  assert.equal(removeTerminalLayoutPane(start, 'source'), null);
});

test('resizing a nested divider leaves sibling geometry and unknown operations untouched', () => {
  const root: TerminalLayout = { kind: 'pane', id: 'root' };
  const split = splitTerminalLayout(root, 'root', 'row', 'right', 'outer');
  const nested = splitTerminalLayout(split, 'right', 'column', 'lower', 'inner');
  const before = terminalLayoutPlacements(nested);
  const resized = terminalLayoutPlacements(resizeTerminalLayout(nested, 'inner', 0.7));
  assert.deepEqual(resized.panes, [
    { id: 'root', x: 0, y: 0, width: 50, height: 100 },
    { id: 'right', x: 50, y: 0, width: 50, height: 70 },
    { id: 'lower', x: 50, y: 70, width: 50, height: 30 },
  ]);
  assert.deepEqual(
    resized.dividers.map(({ id, ratio }) => [id, ratio]),
    [
      ['outer', 0.5],
      ['inner', 0.7],
    ],
  );
  assert.equal(resizeTerminalLayout(nested, 'missing', 0.2), nested);
  assert.deepEqual(before.panes[0], resized.panes[0]);
  assert.equal(removeTerminalLayoutPane(nested, 'missing'), nested);
});
