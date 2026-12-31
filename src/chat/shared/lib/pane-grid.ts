import { constrainSplitRatio } from './split-resize.ts';

// The window owns the grid. Projects own the sessions, terminals and files in
// each group. Only group IDs cross this boundary, never drafts or working paths.
export const MAX_COLUMNS = 3;
export const MAX_ROWS = 3;
export type SplitDirection = 'row' | 'column';
export type SplitSide = 'before' | 'after';
type Cell = { id: string; size: number; background: string[] };
type Column = { size: number; cells: Cell[] };
export type PaneGrid = Column[];
export type PaneRect = { x: number; y: number; width: number; height: number };
export type PaneDivider = PaneRect & { id: string; direction: SplitDirection; ratio: number };

function insert<T>(items: T[], index: number, value: T) {
  return [...items.slice(0, index), value, ...items.slice(index)];
}

function replaceAt<T>(items: T[], index: number, value: T) {
  const result = items.slice();
  result[index] = value;
  return result;
}

function even<T extends { size: number }>(items: T[]) {
  return items.map((item) => ({ ...item, size: 1 / items.length }));
}

export function visiblePanes(grid: PaneGrid) {
  return grid.flatMap((column) => column.cells);
}

export function splitOptions(grid: PaneGrid, id: string) {
  const column = grid.find((col) => col.cells.some((cell) => cell.id === id));
  return { row: !!column && grid.length < MAX_COLUMNS, column: !!column && column.cells.length < MAX_ROWS };
}

// Closing the front group restores the most recently displaced one, even
// when it belongs to a different project.
export function retainPanes(grid: PaneGrid, keep: (id: string) => boolean): PaneGrid {
  const columns = grid.flatMap((column) => {
    const cells = column.cells.flatMap((cell) => {
      const [id, ...background] = [cell.id, ...cell.background].filter(keep);
      if (!id) return [];
      return id === cell.id && background.length === cell.background.length ? cell : { ...cell, id, background };
    });
    if (!cells.length) return [];
    if (cells.length !== column.cells.length) return { ...column, cells: even(cells) };
    return cells.every((cell, i) => cell === column.cells[i]) ? column : { ...column, cells };
  });
  if (columns.length !== grid.length) return even(columns);
  return columns.every((col, i) => col === grid[i]) ? grid : columns;
}

export function splitPane(
  grid: PaneGrid,
  target: string,
  id: string,
  direction: SplitDirection,
  side: SplitSide = 'after',
): PaneGrid {
  if (!splitOptions(grid, target)[direction] || visiblePanes(grid).some((cell) => cell.id === id || cell.background.includes(id)))
    return grid;
  const cell: Cell = { id, size: 1, background: [] };
  const index = grid.findIndex((column) => column.cells.some((row) => row.id === target));
  const offset = side === 'after' ? 1 : 0;
  if (direction === 'row') return even(insert(grid, index + offset, { size: 1, cells: [cell] }));
  const column = grid[index]!;
  const at = column.cells.findIndex((row) => row.id === target);
  return replaceAt(grid, index, { ...column, cells: even(insert(column.cells, at + offset, cell)) });
}

// Fill the first row, then the shortest column. At capacity only the focused
// cell changes. The displaced group stays live and can be selected again.
export function showPane(grid: PaneGrid, id: string, focused: string, vacant?: string): PaneGrid {
  if (visiblePanes(grid).some((cell) => cell.id === id)) return grid;
  const current = retainPanes(grid, (key) => key !== id);
  if (!current.length) return [{ size: 1, cells: [{ size: 1, id, background: [] }] }];
  if (vacant && !visiblePanes(current).some((cell) => cell.id === vacant)) vacant = undefined;
  if (!vacant) {
    if (current.length < MAX_COLUMNS) return splitPane(current, current.at(-1)!.cells[0]!.id, id, 'row');
    const shortest = current.reduce((a, b) => (a.cells.length <= b.cells.length ? a : b));
    if (shortest.cells.length < MAX_ROWS) return splitPane(current, shortest.cells.at(-1)!.id, id, 'column');
  }
  const cells = visiblePanes(current);
  const replace = cells.find((cell) => cell.id === (vacant ?? focused)) ?? cells.at(-1)!;
  return current.map((column) => ({
    ...column,
    cells: column.cells.map((cell) =>
      cell === replace ? { ...cell, id, background: vacant ? cell.background : [cell.id, ...cell.background] } : cell,
    ),
  }));
}

export function swapPanes(grid: PaneGrid, first: string, second: string): PaneGrid {
  const cells = visiblePanes(grid);
  if (first === second || !cells.some((cell) => cell.id === first) || !cells.some((cell) => cell.id === second)) return grid;
  return grid.map((column) => ({
    ...column,
    cells: column.cells.map((cell) => ({ ...cell, id: cell.id === first ? second : cell.id === second ? first : cell.id })),
  }));
}

// Dropping on an edge moves a pane without changing its workspace. An edge
// without room falls back to exchanging the two contents, even in a full grid.
export function movePane(grid: PaneGrid, id: string, target: string, direction: SplitDirection, side: SplitSide) {
  const cells = visiblePanes(grid);
  if (id === target || !cells.some((cell) => cell.id === id) || !cells.some((cell) => cell.id === target)) return grid;
  const remaining = retainPanes(grid, (key) => key !== id);
  if (!splitOptions(remaining, target)[direction]) return swapPanes(grid, id, target);
  return splitPane(remaining, target, id, direction, side);
}

// Only the two neighbours share a resize. Other columns and the third pane keep their sizes.
export function resizeGrid(grid: PaneGrid, id: string, ratio: number): PaneGrid {
  function resize<T extends { size: number }>(items: T[], index: number) {
    const a = items[index];
    const b = items[index + 1];
    if (!a || !b) return items;
    const total = a.size + b.size;
    const next = constrainSplitRatio(ratio, a.size / total);
    const result = items.slice();
    result[index] = { ...a, size: total * next };
    result[index + 1] = { ...b, size: total * (1 - next) };
    return result;
  }
  for (const [index, column] of grid.entries()) {
    if ('row:' + column.cells[0]!.id === id) return resize(grid, index);
    const row = column.cells.findIndex((cell) => 'column:' + cell.id === id);
    if (row >= 0) return replaceAt(grid, index, { ...column, cells: resize(column.cells, row) });
  }
  return grid;
}

// All panes are siblings so that changing the grid never remounts an editor or PTY.
export function gridPlacements(grid: PaneGrid) {
  const panes: (PaneRect & { id: string; background: string[] })[] = [];
  const dividers: PaneDivider[] = [];
  let x = 0;
  for (const [i, column] of grid.entries()) {
    const width = column.size * 100;
    const right = grid[i + 1];
    if (right) {
      const span = column.size + right.size;
      dividers.push({
        id: 'row:' + column.cells[0]!.id,
        direction: 'row',
        x,
        y: 0,
        width: span * 100,
        height: 100,
        ratio: column.size / span,
      });
    }
    let y = 0;
    for (const [j, cell] of column.cells.entries()) {
      const height = cell.size * 100;
      panes.push({ id: cell.id, background: cell.background, x, y, width, height });
      const below = column.cells[j + 1];
      if (below) {
        const span = cell.size + below.size;
        dividers.push({ id: 'column:' + cell.id, direction: 'column', x, y, width, height: span * 100, ratio: cell.size / span });
      }
      y += height;
    }
    x += width;
  }
  return { panes, dividers };
}
