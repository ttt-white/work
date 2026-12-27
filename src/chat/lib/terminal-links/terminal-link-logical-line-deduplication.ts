// Adapted from Orca terminal/links/terminal-link-logical-line-deduplication.ts. See LICENSE in this directory.
import type { WrappedLogicalLine } from './wrapped-terminal-link-ranges.ts'

export function dedupeLogicalLines(logicalLines: WrappedLogicalLine[]): WrappedLogicalLine[] {
  const seen = new Set<string>()
  return logicalLines.filter((logicalLine) => {
    if (seen.has(logicalLine.fingerprint)) {
      return false
    }
    seen.add(logicalLine.fingerprint)
    return true
  })
}
