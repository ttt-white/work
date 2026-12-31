// Adapted from Orca terminal/links/terminal-file-url-target.ts. See LICENSE in this directory.
import {
  LINE_HASH_FRAGMENT_SOURCE,
  parseLineColumn,
  parseLineHashFragment,
  type LineHashLocation
} from './file-link-location.ts'
export type TerminalFileUrlTarget = {
  filePath: string
  line: number | null
  column: number | null
}

// Why: taken whole or not at all, so `#L10n-guide` and `#L1/x` end at `#` as before.
export const TERMINAL_LINE_HASH_FRAGMENT = String.raw`#${LINE_HASH_FRAGMENT_SOURCE}(?![\p{L}\p{N}_\\/-])`

/** Splits a trailing `#L<line>` fragment off a plain path; other `#` stay filename characters. */
export function splitPathLineHash(
  pathText: string
): ({ pathText: string } & LineHashLocation) | null {
  const hashIndex = pathText.lastIndexOf('#')
  const location = hashIndex > 0 ? parseLineHashFragment(pathText.slice(hashIndex)) : null
  return location ? { pathText: pathText.slice(0, hashIndex), ...location } : null
}

function parseUrlPathLineSuffix(
  pathname: string
): ({ suffixLength: number } & LineHashLocation) | null {
  const match = /^.+?(:(\d+)(?::(\d+))?)$/.exec(pathname)
  if (!match) {
    return null
  }
  return { suffixLength: match[1]!.length, ...parseLineColumn(match[2], match[3]) }
}

export function resolveTerminalFileUrlTarget(parsed:URL):TerminalFileUrlTarget|null {
  // Only a local file URI can refer to this desktop workspace.
  if (parsed.protocol !== 'file:' || (parsed.hostname && parsed.hostname !== 'localhost')) return null;
  let filePath;
  try {filePath=decodeURIComponent(parsed.pathname.replace(/^\/([a-z]:\/)/i,'$1'))} catch {return null}
  if(!filePath || /^[\\/]{2}/.test(filePath) || filePath.includes('\0'))return null;
  // Encoded colons belong to the filename; only a literal URL suffix denotes a location.
  const suffix = parseUrlPathLineSuffix(parsed.pathname)
  const suffixPath = suffix ? filePath.slice(0, -suffix.suffixLength) : ''
  const pathTarget =
    suffix && !suffixPath.endsWith('/') && !suffixPath.endsWith('\\')
      ? { filePath: suffixPath, line: suffix.line, column: suffix.column }
      : { filePath, line: null, column: null }
  const hashTarget = parseLineHashFragment(parsed.hash)
  // Why: a line-less fragment (`#L0`, overflow) must not hide a valid `:line(:col)` suffix.
  if (hashTarget?.line != null) {
    return { filePath: pathTarget.filePath, ...hashTarget }
  }
  // Why: Node puts an ES module's position after its query (`eslint.config.mjs?mtime=1:7:31`).
  const querySuffix = pathTarget.line === null ? parseUrlPathLineSuffix(parsed.search) : null
  return querySuffix
    ? { filePath: pathTarget.filePath, line: querySuffix.line, column: querySuffix.column }
    : pathTarget
}
