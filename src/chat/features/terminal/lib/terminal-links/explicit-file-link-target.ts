// Adapted from Orca file-links/explicit-file-link-target.ts. See LICENSE in this directory.
import {
  parseFileLinkLocation,
  type ParsedFileLinkLocation as ParsedExplicitFileLinkTarget
} from './file-link-location.ts'
type ParseExplicitFileLinkTargetOptions = {
  allowRelativeDirectoryPath?: boolean
}

function canKeepTrailingSeparator(pathText: string): boolean {
  // Bare roots are ambiguous link targets; absolute/tilde paths need a real segment to identify directories.
  if (
    /^[\\/]+$/.test(pathText) ||
    /^~[\\/]$/.test(pathText) ||
    /^[\\/]?[A-Za-z]:[\\/]$/.test(pathText)
  ) {
    return false
  }
  return /^(?:~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(pathText)
}

export function parseExplicitFileLinkTarget(
  value: string,
  options: ParseExplicitFileLinkTargetOptions = {}
): ParsedExplicitFileLinkTarget | null {
  const parsed = parseFileLinkLocation(value)
  if (!parsed) {
    return null
  }
  const { pathText, line, column } = parsed
  const hasLineOrColumn = line !== null || column !== null
  if (/^[\\/]\s/.test(pathText)) {
    return null
  }
  if (/[\\/]$/.test(pathText)) {
    const canKeepRelativeDirectory = options.allowRelativeDirectoryPath === true && !hasLineOrColumn
    if (hasLineOrColumn || (!canKeepRelativeDirectory && !canKeepTrailingSeparator(pathText))) {
      return null
    }
  }

  return { pathText, line, column }
}
