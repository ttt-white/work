export function indexEditorLines(text: string): number[] {
  const starts = [0];
  for (let pos = text.indexOf('\n'); pos !== -1; pos = text.indexOf('\n', pos + 1)) starts.push(pos + 1);
  return starts;
}

export function editorLineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! > offset) hi = mid;
    else lo = mid;
  }
  return lo + 1;
}

export function editorLineTarget(
  text: string,
  starts: readonly number[],
  input: string,
): { line: number; offset: number } | null {
  const match = /^(\d+)(?::(\d+))?$/.exec(input.trim());
  if (!match) return null;
  const line = Number(match[1]);
  const column = Number(match[2] ?? 1);
  const start = starts[line - 1];
  if (start === undefined || !Number.isSafeInteger(column) || column < 1) return null;
  const end = starts[line] === undefined ? text.length : starts[line]! - 1;
  const offset = start + column - 1;
  if (offset > end) return null;
  return offsetOnLine(text, line, start, end, column);
}

/** An authored source position can go stale as the file changes. Clamp it to the current draft. */
export function editorLinkedLocation(text: string, starts: readonly number[], line: number, column: number) {
  const boundedLine = Math.max(1, Math.min(line, starts.length));
  const start = starts[boundedLine - 1]!;
  const end = starts[boundedLine] === undefined ? text.length : starts[boundedLine]! - 1;
  return offsetOnLine(text, boundedLine, start, end, column);
}

function offsetOnLine(text: string, line: number, start: number, end: number, column: number) {
  const offset = start + Math.min(column - 1, end - start);
  // A UTF-16 offset cannot put the cursor between an emoji's surrogate halves.
  const code = text.charCodeAt(offset);
  return { line, offset: offset > start && code >= 0xdc00 && code <= 0xdfff ? offset - 1 : offset };
}

export function visibleEditorLines(scrollTop: number, height: number, count: number, rowHeight: number, padding: number) {
  const start = Math.min(count - 1, Math.max(0, Math.floor((scrollTop - padding) / rowHeight) - 1));
  const end = Math.min(count, Math.max(start + 1, Math.ceil((scrollTop + height - padding) / rowHeight) + 1));
  return { start, end, offset: padding + start * rowHeight - scrollTop };
}
