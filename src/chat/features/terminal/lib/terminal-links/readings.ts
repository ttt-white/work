import type { TerminalFileCandidate, TerminalFileMatch, FileLinkTarget } from '@/mygo';
import type { FileLocation } from '../../../markdown/lib/markdown-file-target.ts';
import type { TerminalLinkBuffer, TerminalLinkBufferRange } from './terminal-link-buffer.ts';
import { dedupeLogicalLines } from './terminal-link-logical-line-deduplication.ts';
import { extractTerminalFileLinkReadings, type ParsedTerminalFileLink } from './terminal-links.ts';
import {
  buildHardWrappedPathLogicalLineCandidates,
  buildWrappedLogicalLine,
  rangeForParsedFileLink,
} from './wrapped-terminal-link-ranges.ts';

type Reading = { range: TerminalLinkBufferRange; index: number; text: string; location?: FileLocation; fingerprint: string };
export type TerminalReading = Reading & { target: FileLinkTarget };
export type TerminalReadings = { candidates: TerminalFileCandidate[]; readings: Reading[] };
type Position = TerminalLinkBufferRange['start'];
const compare = (a: Position, b: Position) => a.y - b.y || a.x - b.x;
export function containsCell({ start, end }: TerminalLinkBufferRange, cell: Position) {
  return compare(start, cell) <= 0 && compare(cell, end) <= 0;
}
export function logicalLines(buffer: TerminalLinkBuffer, y: number) {
  const soft = buildWrappedLogicalLine(buffer, y);
  // Do not let fallback guesses bypass the wrapped-line size limits.
  if (!soft) return [];
  const lines = buildHardWrappedPathLogicalLineCandidates(buffer, y);
  lines.push(soft);
  return dedupeLogicalLines(lines);
}

// Keep handle recognition independent from path heuristics. xterm reports
// cell columns, while matches use UTF-16 offsets in a logical (wrapped) line.
export function terminalTaskLinks(buffer: TerminalLinkBuffer, y: number){
 const line=buildWrappedLogicalLine(buffer,y);
 if(!line?.text.includes('task_')) return [];
 const links: {range:TerminalLinkBufferRange;text:string}[]=[];
 for(const match of line.text.matchAll(/(?:^|[^A-Za-z0-9_\/.-])(task_[A-Za-z0-9_-]{1,123})(?![A-Za-z0-9_\/.-])/g)){
   const text=match[1]!;
   const end=match.index+match[0].length;
   const range=rangeForParsedFileLink(line,end-text.length,end);
   if(range && range.start.y<=y && range.end.y>=y) links.push({range,text});
 }
 return links;
}

// A single visible path may span several terminal rows. Remember the exact
// cell layout so a delayed host response cannot attach to replacement output.
export function terminalReadings(buffer: TerminalLinkBuffer, y: number, windows: boolean, at?: Position): TerminalReadings {
  const candidates: TerminalFileCandidate[] = [],
    readings: Reading[] = [];
  const indices = new Map<string, number>();
  for (const line of logicalLines(buffer, y)) {
    const parsed = extractTerminalFileLinkReadings(line.text, windows, { trimmedLineStart: (line.rows[0]?.columns[0] ?? 0) > 0 });
    const add = (link: ParsedTerminalFileLink, repoRoot: boolean) => {
      const range = rangeForParsedFileLink(line, link.startIndex, link.endIndex);
      if (!range || range.start.y > y || range.end.y < y || (at && !containsCell(range, at))) return;
      const path = link.pathText;
      if (!path || path.length > 8192) return;
      const key = (repoRoot ? 'r' : 'c') + path;
      let index = indices.get(key);
      if (index === undefined) {
        if (candidates.length >= 128) return;
        index = candidates.length;
        indices.set(key, index);
        candidates.push({ path, repoRoot });
      }
      readings.push({
        index,
        range,
        text: link.displayText,
        fingerprint: line.fingerprint,
        ...(link.line ? { location: { line: link.line, column: link.column ?? 1 } } : {}),
      });
    };
    for (const link of parsed.links) add(link, false);
    for (const link of parsed.guesses) add(link, false);
    for (const link of parsed.repoRootGuesses) add(link, true);
  }
  return { candidates, readings };
}

// Choose only after verification. A failed longer guess must not swallow an
// existing path, and a shorter hit inside a quoted filename is not a sibling.
export function verifiedTerminalLinks(
  batch: TerminalReadings,
  matches: TerminalFileMatch[],
  fingerprints: Set<string>,
): TerminalReading[] {
  const targets = new Map(matches.map((row) => [row.index, row.target]));
  const ordered = batch.readings
    .filter((item) => targets.has(item.index) && fingerprints.has(item.fingerprint))
    .sort((a, b) => b.text.length - a.text.length || compare(a.range.start, b.range.start));
  const kept: TerminalReading[] = [];
  for (const item of ordered) {
    const target = targets.get(item.index);
    if (
      !target ||
      kept.some((other) => compare(item.range.end, other.range.start) >= 0 && compare(item.range.start, other.range.end) <= 0)
    )
      continue;
    kept.push({ ...item, target });
  }
  return kept.sort((a, b) => compare(a.range.start, b.range.start));
}

export type LinkGesture = 'actions' | 'open' | 'system' | 'none';
export function terminalLinkGesture(
  event: Pick<MouseEvent, 'button' | 'altKey' | 'metaKey' | 'ctrlKey' | 'shiftKey'>,
  mac: boolean,
  preference: Exclude<LinkGesture, 'system'>,
): LinkGesture {
  if (event.altKey) return 'none';
  if (event.button === 0 && (mac ? event.metaKey : event.ctrlKey)) return event.shiftKey ? 'system' : 'open';
  if (event.metaKey || event.ctrlKey || event.shiftKey) return 'none';
  return event.button === 1 ? 'open' : event.button === 0 ? preference : 'none';
}
