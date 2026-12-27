import { diffArrays } from 'diff';
import type { EditorBlame, BlameCommit } from '../../mygo.ts';

// Git counts LF-delimited records. Monaco removes an initial BOM and the CR
// from CRLF. A trailing editor-only empty line has no commit attached.
export function lineAttribution(base: EditorBlame, buffer: string[]): (BlameCommit | null | undefined)[] | undefined {
  if (!base.text || !base.lines?.length || buffer.length > 120_000) return;
  const lines = base.text
    .replace(/^\ufeff/, '')
    .split('\n')
    .map((s) => (s.endsWith('\r') ? s.slice(0, -1) : s));
  const edits = diffArrays(lines, buffer, { timeout: 50 });
  if (!edits) return;
  const out = Array<BlameCommit | null | undefined>(buffer.length);
  let before = 0,
    after = 0;
  for (const chunk of edits) {
    if (chunk.removed) {
      before += chunk.count;
      continue;
    }
    if (chunk.added) {
      out.fill(null, after, after + chunk.count);
      after += chunk.count;
      continue;
    }
    for (let i = 0; i < chunk.count; i++) {
      const ref = base.lines[before++];
      out[after++] = ref === undefined ? undefined : base.commits[ref];
    }
  }
  return out;
}

export function blameLabel(commit: BlameCommit | null, now = Date.now()) {
  if (!commit) return '未提交的更改';
  const seconds = Math.round((commit.time * 1000 - now) / 1000);
  const format = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
  for (const [count, unit] of [
    [31536000, 'year'],
    [2592000, 'month'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ] as const) {
    if (Math.abs(seconds) >= count) return commit.author + '，' + format.format(Math.trunc(seconds / count), unit);
  }
  return commit.author + '，刚刚';
}

export function blameDetails(commit: BlameCommit) {
  const author = commit.email ? commit.author + ' <' + commit.email + '>' : commit.author;
  const date = new Date(commit.time * 1000).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  return [author, date + ' · ' + commit.hash.slice(0, 8), commit.subject];
}
