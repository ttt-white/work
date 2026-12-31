import { diffArrays } from 'diff';
import type { EditorBlame, BlameCommit } from '../../../../mygo.ts';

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

export { blameDetails, blameLabel } from './blame-label.ts';
