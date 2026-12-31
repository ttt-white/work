import { fold, foldedQuery } from './transcript-fold.ts';
const SKIP = '.sr-only, [hidden], .native-chat-disclosure[inert], [data-native-chat-find-skip]';
const JOIN = 'code, [data-word-group]';

function appendRanges(nodes: Text[], query: string, ranges: Range[]) {
  const original = nodes.map((node) => node.data).join('');
  const folded = fold(original);
  if (!folded.includes(query)) return;
  const starts: number[] = [];
  const ends: number[] = [];
  if (original.length !== folded.length) {
    let offset = 0;
    for (const char of original) {
      for (let i = 0; i < fold(char).length; i++) {
        starts.push(offset);
        ends.push(offset + char.length);
      }
      offset += char.length;
    }
  }
  let nodeIndex = 0;
  let offset = 0;
  for (let start = folded.indexOf(query); start !== -1; start = folded.indexOf(query, start + query.length)) {
    const begin = starts[start] ?? start;
    const end = ends[start + query.length - 1] ?? start + query.length;
    while (nodeIndex < nodes.length - 1 && offset + nodes[nodeIndex]!.length <= begin) offset += nodes[nodeIndex++]!.length;
    const range = nodes[0]!.ownerDocument.createRange();
    range.setStart(nodes[nodeIndex]!, begin - offset);
    while (nodeIndex < nodes.length - 1 && offset + nodes[nodeIndex]!.length < end) offset += nodes[nodeIndex++]!.length;
    range.setEnd(nodes[nodeIndex]!, end - offset);
    ranges.push(range);
  }
}

export function transcriptFindRanges(column: HTMLElement, input: string): Range[] {
  const query = foldedQuery(input);
  if (!query) return [];
  const walker = column.ownerDocument.createTreeWalker(column, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      return parent &&
        !parent.closest(SKIP) &&
        parent.checkVisibility?.({ visibilityProperty: true }) !== false &&
        (node.textContent?.trim() || parent.closest(JOIN))
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });
  const ranges: Range[] = [];
  let current = walker.nextNode() as Text | null;
  while (current) {
    let joined = current.parentElement?.closest(JOIN) ?? null;
    while (joined?.parentElement?.closest(JOIN)) joined = joined.parentElement.closest(JOIN);
    const group = [current];
    current = walker.nextNode() as Text | null;
    while (current && joined?.contains(current)) {
      group.push(current);
      current = walker.nextNode() as Text | null;
    }
    appendRanges(group, query, ranges);
  }
  return ranges;
}

const visible: Map<symbol, { matches: Range[]; active?: Range | undefined }> = new Map();

export function paintTranscriptFind(key: symbol, matches?: Range[], active?: Range) {
  if (typeof Highlight !== 'function' || !CSS.highlights) return;
  if (matches?.length) visible.set(key, { matches, active });
  else visible.delete(key);
  const all = new Highlight();
  const selected = new Highlight();
  selected.priority = 1;
  for (const group of visible.values()) {
    for (const range of group.matches) all.add(range);
    if (group.active) selected.add(group.active);
  }
  for (const [name, highlight] of [
    ['native-chat-find-match', all],
    ['native-chat-find-active-match', selected],
  ] as const) {
    if (highlight.size) CSS.highlights.set(name, highlight);
    else CSS.highlights.delete(name);
  }
}
