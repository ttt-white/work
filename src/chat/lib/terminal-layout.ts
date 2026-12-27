import { constrainSplitRatio } from './split-resize.ts';

export type TerminalSplitDirection = 'row' | 'column';

export type TerminalLayout =
  | { kind: 'pane'; id: string }
  | {
      kind: 'split';
      id: string;
      direction: TerminalSplitDirection;
      ratio: number;
      first: TerminalLayout;
      second: TerminalLayout;
    };

type Rect = { x: number; y: number; width: number; height: number };
export type TerminalPlacement = Rect & { id: string };
export type TerminalDivider = TerminalPlacement & { direction: TerminalSplitDirection; ratio: number };

export function splitTerminalLayout(
  node: TerminalLayout,
  sourceId: string,
  direction: TerminalSplitDirection,
  paneId: string,
  splitId: string,
): TerminalLayout {
  if (node.kind === 'pane') {
    return node.id === sourceId
      ? { kind: 'split', id: splitId, direction, ratio: 0.5, first: node, second: { kind: 'pane', id: paneId } }
      : node;
  }
  const first = splitTerminalLayout(node.first, sourceId, direction, paneId, splitId);
  const second = splitTerminalLayout(node.second, sourceId, direction, paneId, splitId);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

export function removeTerminalLayoutPane(node: TerminalLayout, paneId: string): TerminalLayout | null {
  if (node.kind === 'pane') return node.id === paneId ? null : node;
  const first = removeTerminalLayoutPane(node.first, paneId);
  const second = removeTerminalLayoutPane(node.second, paneId);
  if (!first) return second;
  if (!second) return first;
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

export function resizeTerminalLayout(node: TerminalLayout, splitId: string, ratio: number): TerminalLayout {
  if (node.kind === 'pane') return node;
  if (node.id === splitId) {
    const next = constrainSplitRatio(ratio, node.ratio);
    return node.ratio === next ? node : { ...node, ratio: next };
  }
  const first = resizeTerminalLayout(node.first, splitId, ratio);
  const second = resizeTerminalLayout(node.second, splitId, ratio);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

/** Flatten the layout so splitting and collapsing never reparents an existing xterm instance. */
export function terminalLayoutPlacements(layout: TerminalLayout) {
  const panes: TerminalPlacement[] = [];
  const dividers: TerminalDivider[] = [];
  function visit(node: TerminalLayout, rect: Rect) {
    if (node.kind === 'pane') {
      panes.push({ ...rect, id: node.id });
      return;
    }
    dividers.push({ ...rect, id: node.id, direction: node.direction, ratio: node.ratio });
    if (node.direction === 'row') {
      const width = rect.width * node.ratio;
      visit(node.first, { ...rect, width });
      visit(node.second, { ...rect, x: rect.x + width, width: rect.width - width });
    } else {
      const height = rect.height * node.ratio;
      visit(node.first, { ...rect, height });
      visit(node.second, { ...rect, y: rect.y + height, height: rect.height - height });
    }
  }
  visit(layout, { x: 0, y: 0, width: 100, height: 100 });
  return { panes, dividers };
}
