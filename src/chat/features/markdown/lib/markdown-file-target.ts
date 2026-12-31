import { isLocalImageSource } from './markdown-linked-images.ts';

export type FileLocation = { line: number; column: number };

type MarkdownFileTarget = { path: string; location?: FileLocation };

const LINE_FRAGMENT = /^(?:L|line-?)(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i;
const FILE_SUFFIX = /^(.*?):(\d+)(?::(\d+))?$/;
const BARE_FILENAME = /^(?:[^\s:/\\]+\.[\p{L}\p{N}_+-]+|Dockerfile|Makefile|README|LICENSE|Gemfile|Rakefile)$/iu;

function position(lineText: string | undefined, columnText: string | undefined): FileLocation | undefined {
  const line = Number(lineText);
  const column = Number(columnText);
  if (!Number.isSafeInteger(line) || line < 1) return;
  return { line, column: Number.isSafeInteger(column) && column > 0 ? column : 1 };
}

/** Separate a Markdown link's file identity from its 1-based editor position. */
export function markdownFileTarget(href: string): MarkdownFileTarget | undefined {
  try {
    const hashAt = href.indexOf('#');
    const hash = hashAt === -1 ? '' : decodeURIComponent(href.slice(hashAt + 1));
    let pathText = hashAt === -1 ? href : href.slice(0, hashAt);
    const fileUri = /^file:/i.test(pathText);
    if (fileUri) {
      if (!/^file:\//i.test(pathText) || pathText.includes('?')) return;
      const url = new URL(pathText);
      if ((url.hostname && url.hostname !== 'localhost') || url.username || url.password) return;
      pathText = url.pathname.replace(/^\/([a-z]:\/)/i, '$1');
    }

    // Don't mistake a scheme like mailto:123 (or a bare drive prefix) for a filename.
    const suffix = FILE_SUFFIX.exec(pathText);
    const base = suffix?.[1];
    const local = isLocalImageSource(pathText) && !/^[a-z]:$/i.test(base ?? '');
    const hasSuffix = !!base && (local || BARE_FILENAME.test(base));
    if (!fileUri && !local && !hasSuffix) return;
    if (hasSuffix) pathText = base;

    // Parse before decoding the path so literal %3A and %23 remain part of the filename.
    const path = decodeURIComponent(pathText);
    // Reject control characters in decoded destinations, including percent-encoded NUL.
    // oxlint-disable-next-line eslint/no-control-regex
    if (!path || /^[\\/]{2}/.test(path) || /[\x00-\x1f]/.test(path)) return;
    const fragment = LINE_FRAGMENT.exec(hash);
    const location = fragment ? position(fragment[1], fragment[2]) : hasSuffix ? position(suffix[2], suffix[3]) : undefined;
    return location ? { path, location } : { path };
  } catch {
    return;
  }
}
