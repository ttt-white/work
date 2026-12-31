import type { FileChange, GitComparison } from '../../../../mygo.ts';
import type { GitView } from './git-review.ts';

export type NoteRange = { lineNumber: number; startLine?: number };
export type ReviewNote = NoteRange & {
  id: string;
  filePath: string;
  body: string;
  createdAt: number;
  updatedAt?: number;
  source: 'diff' | 'markdown';
  selectedText?: string;
};
export const reviewNotesKey = (id: string) => 'work:worktree-review-notes:v1:' + id;
export function noteBodyState(text: string) {
  let bytes = 0;
  for (const c of text) {
    const point = c.codePointAt(0) ?? 0;
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
    if (bytes > 65536) return 'too-long';
    if (/\S/.test(c)) return 'ready';
  }
  return 'empty';
}
export function readReviewNotes(value: unknown): ReviewNote[] {
  const seen = new Set<string>();
  if (!Array.isArray(value)) return [];
  return value.filter((raw: unknown): raw is ReviewNote => {
    const item = raw as Partial<ReviewNote> | null;
    if (
      !item ||
      typeof item.id !== 'string' ||
      !item.id ||
      seen.has(item.id) ||
      typeof item.body !== 'string' ||
      !item.body.trim() ||
      typeof item.filePath !== 'string' ||
      !item.filePath ||
      item.filePath.includes('\0') ||
      item.filePath.split('/').some((p) => p === '..' || !p) ||
      !Number.isSafeInteger(item.lineNumber) ||
      !item.lineNumber ||
      item.lineNumber < 1 ||
      !Number.isFinite(item.createdAt) ||
      !['diff', 'markdown'].includes(item.source ?? '')
    )
      return false;
    if (
      item.startLine !== undefined &&
      (!Number.isSafeInteger(item.startLine) || item.startLine < 1 || item.startLine >= item.lineNumber)
    )
      return false;
    if (item.selectedText !== undefined && typeof item.selectedText !== 'string') return false;
    if (item.updatedAt !== undefined && !Number.isFinite(item.updatedAt)) return false;
    seen.add(item.id);
    return true;
  });
}
export function orderNoteRange(a: number, b: number): NoteRange {
  return a === b ? { lineNumber: a } : { startLine: Math.min(a, b), lineNumber: Math.max(a, b) };
}
export function noteLocation(note: NoteRange) {
  return note.startLine ? note.startLine + '-' + note.lineNumber : String(note.lineNumber);
}
function quotedComment(body: string) {
  const escaped = body.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\r', '\\r').replaceAll('\n', '\\n');
  return '用户备注："' + escaped + '"';
}
export function formatReviewNotes(notes: readonly ReviewNote[]) {
  return notes
    .map((n) => {
      const lines = ['文件：' + n.filePath];
      if (n.source === 'markdown') lines.push('来源：Markdown');
      lines.push('第 ' + noteLocation(n) + ' 行');
      const excerpt = n.selectedText?.trim();
      if (n.source === 'markdown' && excerpt) lines.push('摘录：\n> ' + excerpt.replace(/\r\n?|\n/g, '\n> '));
      lines.push(quotedComment(n.body));
      return lines.join('\n');
    })
    .join('\n\n');
}
export function reviewNotesPrompt(notes: readonly ReviewNote[], content?: string) {
  const details = content === undefined ? formatReviewNotes(notes) : markdownNotesPrompt(notes, content);
  return details ? details + '\n\n请用简体中文回复。保留原始文件路径和代码标识符。' : '';
}
export function notesByFile(notes: ReviewNote[], sort = true) {
  const groups = new Map<string, ReviewNote[]>();
  for (const n of notes) {
    const group = groups.get(n.filePath) ?? [];
    group.push(n);
    groups.set(n.filePath, group);
  }
  if (sort) for (const group of groups.values()) group.sort((a, b) => a.lineNumber - b.lineNumber);
  return groups;
}
export function noteDestination(note: ReviewNote, changes: FileChange[], comparison: GitComparison | null): GitView | null {
  if (note.source === 'markdown') return null;
  const path = note.filePath;
  const matches = changes.filter((e) => e.path === path);
  const current = matches.find((e) => !e.staged) ?? matches[0];
  if (current) return { kind: 'file', path, staged: current.staged };
  const entry = comparison?.entries.find((e) => e.path === path);
  if (entry && comparison?.base)
    return { kind: 'branch', path, base: comparison.base, ...(entry.oldPath ? { oldPath: entry.oldPath } : {}) };
  return null;
}
export function matchesNote(a: ReviewNote, b: ReviewNote) {
  return (
    a.id === b.id &&
    a.body === b.body &&
    a.filePath === b.filePath &&
    a.lineNumber === b.lineNumber &&
    a.startLine === b.startLine &&
    a.source === b.source &&
    a.selectedText === b.selectedText &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt
  );
}
export function removeDelivered(notes: ReviewNote[], sent: ReviewNote[]) {
  const snapshot = new Map(sent.map((n) => [n.id, n]));
  return notes.filter((n) => {
    const prior = snapshot.get(n.id);
    return !prior || !matchesNote(n, prior);
  });
}
// A dragged selection cannot cross a missing hunk in the patch.
export function commentRange(anchor: number, focus: number, lines: ReadonlySet<number>): NoteRange | null {
  if (!lines.has(anchor)) return null;
  const step = focus > anchor ? 1 : -1;
  let end = anchor;
  while (end !== focus && lines.has(end + step)) end += step;
  return orderNoteRange(anchor, end);
}

// A deep link may address a later page. Scan the raw patch once without
// allocating React rows for the rest of a large generated file.
export function patchRevealSize(raw: string, line: number, page = 1000) {
  let after = 0,
    offset = 0;
  for (const text of raw.split('\n')) {
    offset++;
    if (text.startsWith('@@ ')) {
      const marker = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      after = Number(marker?.[1] ?? 0);
      if (after > line) return 0;
    } else if (after && (text.startsWith('+') || text.startsWith(' '))) {
      if (after === line) return Math.ceil(offset / page) * page;
      after++;
    }
  }
  return 0;
}

export function markdownExcerpt(content: string, range: NoteRange) {
  const lines = content.split(/\r\n?|\n/).slice((range.startLine ?? range.lineNumber) - 1, range.lineNumber);
  return (lines.length > 8 ? [...lines.slice(0, 4), '...', ...lines.slice(-4)] : lines).join('\n').trim();
}
export function markdownNotesPrompt(notes: readonly ReviewNote[], content: string) {
  const sorted = [...notes].sort(
    (a, b) =>
      a.filePath.localeCompare(b.filePath) ||
      (a.startLine ?? a.lineNumber) - (b.startLine ?? b.lineNumber) ||
      a.lineNumber - b.lineNumber ||
      a.createdAt - b.createdAt,
  );
  return Array.from(notesByFile(sorted, false).entries())
    .map(([path, batch]) => {
      const details = batch.map((n) => {
        const excerpt = n.selectedText?.trim() || markdownExcerpt(content, n);
        return [
          '第 ' + noteLocation(n) + ' 行',
          ...(excerpt ? ['摘录：\n> ' + excerpt.replace(/\r\n?|\n/g, '\n> ')] : []),
          quotedComment(n.body),
        ].join('\n');
      });
      return ['文件：' + path, '来源：Markdown', '', details.join('\n\n')].join('\n');
    })
    .join('\n\n');
}
