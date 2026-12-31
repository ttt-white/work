import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gridPlacements,
  movePane,
  resizeGrid,
  retainPanes,
  showPane,
  splitOptions,
  splitPane,
  swapPanes,
  visiblePanes,
  type PaneGrid,
} from '../../../src/chat/shared/lib/pane-grid.ts';

const ids = (grid: PaneGrid) => visiblePanes(grid).map((cell) => cell.id);
const fill = (count: number) =>
  Array.from({ length: count }, (_, i) => String(i + 1)).reduce<PaneGrid>((grid, id) => showPane(grid, id, '1'), []);
function check(grid: PaneGrid, expected: Set<string>) {
  const all = visiblePanes(grid).flatMap((cell) => [cell.id, ...cell.background]);
  assert.equal(all.length, expected.size);
  assert.deepEqual(new Set(all), expected);
  assert.ok(grid.length <= 3);
  for (const col of grid) assert.ok(col.cells.length > 0 && col.cells.length <= 3);
  const { panes, dividers } = gridPlacements(grid);
  assert.equal(dividers.length, Math.max(panes.length - 1, 0));
  const sum = panes.reduce((area, pane) => area + pane.width * pane.height, 0);
  assert.ok(Math.abs(sum - (panes.length ? 10000 : 0)) < 1e-6);
  for (const [i, a] of panes.entries()) {
    assert.ok(a.width > 0 && a.height > 0 && a.x >= 0 && a.y >= 0);
    assert.ok(a.x + a.width <= 100.000001 && a.y + a.height <= 100.000001);
    for (const b of panes.slice(i + 1)) {
      assert.ok(
        a.x + a.width <= b.x + 1e-6 ||
          b.x + b.width <= a.x + 1e-6 ||
          a.y + a.height <= b.y + 1e-6 ||
          b.y + b.height <= a.y + 1e-6,
      );
    }
  }
}

test('shared chats fill the top row then the shortest column, with no fourth row or column', () => {
  const grid = fill(9);
  assert.deepEqual(ids(grid), ['1', '4', '7', '2', '5', '8', '3', '6', '9']);
  assert.equal(showPane(grid, '5', '3'), grid);
  for (const direction of ['row', 'column'] as const) assert.equal(splitPane(grid, '3', '10', direction), grid);
  assert.deepEqual(splitOptions(fill(7), '1'), { row: false, column: false });
  assert.deepEqual(splitOptions(fill(7), '2'), { row: false, column: true });
  const reused = showPane(fill(4), 'new', '2', '4');
  assert.deepEqual(ids(reused), ['1', 'new', '2', '3']);
  assert.deepEqual(visiblePanes(reused)[1]?.background, []);
});

test('replacement and reopening only change the focused cell, preserving its history and geometry', () => {
  const full = resizeGrid(fill(9), 'column:5', 0.33);
  const next = showPane(showPane(full, '10', '5'), '11', '10');
  assert.deepEqual(visiblePanes(next)[4]?.background, ['10', '5']);
  assert.deepEqual(
    retainPanes(next, (id) => id !== '11' && id !== '10'),
    full,
  );
  const restored = showPane(next, '5', '11');
  assert.deepEqual(ids(restored), ids(full));
  assert.deepEqual(visiblePanes(restored)[4]?.background, ['11', '10']);
  assert.deepEqual(
    retainPanes(restored, (id) => id !== '5'),
    next.map((column) => ({
      ...column,
      cells: column.cells.map((cell) => ({ ...cell, background: cell.background.filter((id) => id !== '5') })),
    })),
  );
});

test('a divider resizes only its two neighbours and each column has its own rows', () => {
  const grid = fill(8);
  const resized = resizeGrid(grid, 'column:1', -1);
  assert.equal(resized[1], grid[1]);
  assert.equal(resized[0]?.cells[2], grid[0]?.cells[2]);
  assert.equal(gridPlacements(resized).dividers.find((row) => row.id === 'column:1')?.ratio, 0.15);
  assert.equal(resizeGrid(grid, 'missing', 0), grid);
  const wide = resizeGrid(grid, 'row:1', 0.68);
  assert.equal(wide[2], grid[2]);
  assert.deepEqual(wide[1]?.cells, grid[1]?.cells);
  assert.equal(movePane(grid, '1', 'missing', 'row', 'before'), grid);
  assert.equal(swapPanes(grid, 'missing', '4'), grid);
  assert.deepEqual(movePane(fill(9), '4', '3', 'row', 'after'), swapPanes(fill(9), '4', '3'));
});

test('mixed moves, splits, selections, closes and resizes keep every identity exactly once and tile the viewport', () => {
  let seed = 26378;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)]!;
  let grid: PaneGrid = [];
  const expected = new Set<string>();
  for (let i = 0; i < 1000; i++) {
    const visible = ids(grid),
      source = pick(visible),
      target = pick(visible),
      id = String(i);
    const direction = random() < 0.5 ? 'column' : 'row';
    const side = random() < 0.5 ? 'before' : 'after';
    const op = Math.floor(random() * 8);
    if (!grid.length || op === 0) {
      grid = showPane(grid, id, source);
      expected.add(id);
    } else if (op === 1) {
      grid = movePane(grid, source, target, direction, side);
    } else if (op === 2) grid = swapPanes(grid, source, target);
    else if (op === 3 || op === 4) {
      const close = op === 3 ? source : pick([...expected]);
      expected.delete(close);
      grid = retainPanes(grid, (key) => key !== close);
    } else if (op === 5) grid = showPane(grid, pick([...expected]), source);
    else if (op === 6) {
      const next = splitPane(grid, source, id, direction, side);
      if (next !== grid) expected.add(id);
      grid = next;
    } else {
      const divider = pick(gridPlacements(grid).dividers);
      if (divider) grid = resizeGrid(grid, divider.id, random());
    }
    check(grid, expected);
  }
});
