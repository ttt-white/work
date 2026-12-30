// File ranking and folder candidates for the composer's `@` mention menu, mirroring Orca's
// quick-open search (filename-first fuzzy scoring, recent picks first, folders after files).

const MENTION_FILE_LIMIT = 20;
const QUICK_OPEN_RESULT_LIMIT = 50;
const QUICK_OPEN_QUERY_MAX_BYTES = 2 * 1024;
const HISTORY_KEY = 'work.mention-history.v1';
const MAX_HISTORY = 60;

let historyCache: Record<string, string[]> | null = null;

function readHistory(): Record<string, string[]> {
  if (historyCache) {
    return historyCache;
  }
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    historyCache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, string[]>) : {};
  } catch {
    historyCache = {};
  }
  return historyCache;
}

export function mentionHistoryFor(workspacePath: string): string[] {
  return readHistory()[workspacePath] ?? [];
}

export function rememberMentionFile(workspacePath: string, path: string): void {
  const history = readHistory();
  const current = history[workspacePath] ?? [];
  const next = [path, ...current.filter((entry) => entry !== path)].slice(0, MAX_HISTORY);
  history[workspacePath] = next;
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Storage can be unavailable in restricted WebViews; in-memory history still helps.
  }
}

export function isFolderPath(path: string): boolean {
  return path.endsWith('/');
}

const withFolders = new WeakMap<readonly string[], readonly string[]>();
const folderPathLimit = (fileCount: number) => Math.max(256, Math.ceil(fileCount / 8));

/** The listing's files, then the folders holding them as `dir/`, like Orca's quick-open candidates. */
export function withFolderPaths(files: readonly string[]): readonly string[] {
  const cached = withFolders.get(files);
  if (cached) {
    return cached;
  }
  const limit = folderPathLimit(files.length);
  const folderSet = new Set<string>();
  for (const file of files) {
    for (let end = file.lastIndexOf('/'); end > 0; end = file.lastIndexOf('/', end - 1)) {
      const folder = file.slice(0, end + 1);
      if (folderSet.has(folder)) {
        break;
      }
      folderSet.add(folder);
    }
  }
  const depthOf = (folder: string) => {
    let depth = 0;
    for (let index = folder.indexOf('/'); index !== -1; index = folder.indexOf('/', index + 1)) {
      depth += 1;
    }
    return depth;
  };
  const folders = [...folderSet]
    .map((folder) => ({ folder, depth: depthOf(folder) }))
    .sort((a, b) => a.depth - b.depth || 0)
    .slice(0, limit)
    .map((row) => row.folder);
  const result = folders.length > 0 ? [...files, ...folders] : files;
  withFolders.set(files, result);
  return result;
}

const NON_ASCII = /[\u0080-\u{10ffff}]/u;

function composeQuickOpenText(text: string): string {
  return NON_ASCII.test(text) ? text.normalize('NFC') : text;
}

function lowerQuickOpenText(text: string): string {
  return composeQuickOpenText(text.toLowerCase()).replaceAll('\u03c2', '\u03c3');
}

type PreparedFile = {
  path: string;
  lowerPath: string;
  lowerFilename: string;
  inputIndex: number;
  boundaries?: Set<number> | undefined;
};

function identifierBoundaries(searchPath: string): Set<number> | undefined {
  const isUpper = (code: number) => code >= 65 && code <= 90;
  const isLower = (code: number) => code >= 97 && code <= 122;
  let boundaries: Set<number> | undefined;
  for (let index = 1; index < searchPath.length; index++) {
    if (!isUpper(searchPath.charCodeAt(index))) {
      continue;
    }
    const previous = searchPath.charCodeAt(index - 1);
    if (
      isLower(previous) ||
      (previous >= 48 && previous <= 57) ||
      (isUpper(previous) && isLower(searchPath.charCodeAt(index + 1)))
    ) {
      (boundaries ??= new Set()).add(index);
    }
  }
  return boundaries;
}

function prepareFile(path: string, inputIndex: number, scanCamelCase = true): PreparedFile {
  const ascii = !NON_ASCII.test(path);
  const slashed = path.includes('\\') ? path.replace(/\\/g, '/') : path;
  const searchPath = ascii ? slashed : composeQuickOpenText(slashed);
  const lowerPath = ascii ? searchPath.toLowerCase() : lowerQuickOpenText(searchPath);
  const nameEnd = lowerPath.endsWith('/') ? lowerPath.length - 1 : lowerPath.length;
  const file: PreparedFile = {
    path,
    lowerPath,
    lowerFilename: lowerPath.slice(lowerPath.lastIndexOf('/', nameEnd - 1) + 1, nameEnd),
    inputIndex,
  };
  if (scanCamelCase && /[A-Z]/.test(searchPath)) {
    file.boundaries = identifierBoundaries(searchPath);
  }
  return file;
}

type PreparedListing = { files: PreparedFile[]; camelCaseScanned: boolean };
// Workspace listings are immutable; a replacement array gets a fresh index and old listings can be collected.
const preparedListings = new WeakMap<readonly string[], PreparedListing>();

function prepareListing(paths: readonly string[], scanCamelCase: boolean): readonly PreparedFile[] {
  let listing = preparedListings.get(paths);
  if (!listing) {
    listing = { files: paths.map((path, index) => prepareFile(path, index, scanCamelCase)), camelCaseScanned: scanCamelCase };
    preparedListings.set(paths, listing);
  } else if (scanCamelCase && !listing.camelCaseScanned) {
    for (const file of listing.files) {
      const searchPath = composeQuickOpenText(file.path.replaceAll('\\', '/'));
      if (/[A-Z]/.test(searchPath)) {
        file.boundaries = identifierBoundaries(searchPath);
      }
    }
    listing.camelCaseScanned = true;
  }
  return listing.files;
}

function filenameContainsSeparatorVariant(filename: string, query: string): boolean {
  for (let start = 0; start <= filename.length - query.length; start++) {
    let offset = 0;
    while (offset < query.length) {
      const expected = query[offset];
      const actual = filename[start + offset];
      if (
        expected !== actual &&
        !((expected === '-' || expected === '_') && (actual === '-' || actual === '_' || actual === ' '))
      ) {
        break;
      }
      offset += 1;
    }
    if (offset === query.length) {
      return true;
    }
  }
  return false;
}

function separatorEquivalentPrefixEnd(filename: string, query: string, start: number): number {
  let qi = 0;
  for (let fi = start; fi <= filename.length; fi++) {
    const code = filename.charCodeAt(fi);
    if (qi > 0 && (code === 45 || code === 95 || code === 32)) {
      continue;
    }
    if (qi === query.length) {
      return fi;
    }
    if (code !== query.charCodeAt(qi)) {
      return -1;
    }
    qi += 1;
  }
  return -1;
}

function matchSeparatorAlternatives(query: string, path: string, boundaries: ReadonlySet<number> | undefined): number | null {
  if (!boundaries?.size && !/[-_ ]/.test(path)) {
    return null;
  }
  let previous = new Float64Array(path.length + 1).fill(Infinity);
  let current = new Float64Array(path.length + 1);
  previous[0] = 0;
  for (let qi = 0; qi < query.length; qi++) {
    current.fill(Infinity);
    const separator = query[qi] === '-' || query[qi] === '_';
    let best = Infinity;
    for (let ti = 0; ti < path.length; ti++) {
      if (ti > 0) {
        best = Math.min(best, (previous[ti] ?? Infinity) - ti);
      }
      const actual = path[ti];
      const matches = separator ? actual === '-' || actual === '_' || actual === ' ' : actual === query[qi];
      if (matches) {
        const prefix = Math.min(previous[0] ?? Infinity, best + ti);
        const boundary = ti > 0 && '/.-_'.includes(path[ti - 1] ?? '') ? 5 : 0;
        current[ti + 1] = Math.min(current[ti + 1] ?? Infinity, prefix - boundary);
      }
      if (separator && ti > 0 && boundaries?.has(ti)) {
        current[ti] = Math.min(current[ti] ?? Infinity, (previous[ti] ?? Infinity) + 2);
      }
    }
    [previous, current] = [current, previous];
  }
  const score = previous.reduce((best, value) => Math.min(best, value), Infinity);
  return Number.isFinite(score) ? score : null;
}

function filenamePrefixBonus(filename: string, query: string, queryWithoutSeparators: string | undefined): number {
  const nameStart = filename.charCodeAt(0) === 46 && query.charCodeAt(0) !== 46 ? 1 : 0;
  let prefixEnd = -1;
  if (queryWithoutSeparators === undefined) {
    prefixEnd = filename.startsWith(query, nameStart) ? nameStart + query.length : -1;
  } else if (queryWithoutSeparators !== '') {
    prefixEnd = separatorEquivalentPrefixEnd(filename, queryWithoutSeparators, nameStart);
  }
  if (prefixEnd === -1) {
    return 0;
  }
  return prefixEnd === filename.length || filename.lastIndexOf('.') === prefixEnd ? 100 : 50;
}

function fuzzyMatchIndexedFile(
  query: string,
  file: PreparedFile,
  queryWithoutSeparators?: string,
  searchStart = 0,
): number | null {
  const equivalentSeparators = queryWithoutSeparators !== undefined;
  const { lowerPath } = file;
  let qi = 0;
  let score = 0;
  let lastMatchIdx = -1;
  while (qi < query.length) {
    const next = lastMatchIdx === -1 ? searchStart : lastMatchIdx + 1;
    let ti = lowerPath.indexOf(query[qi] ?? '', next);
    if (equivalentSeparators && (query[qi] === '-' || query[qi] === '_')) {
      for (const separator of ['-', '_', ' ']) {
        const alternate = lowerPath.indexOf(separator, next);
        if (alternate !== -1 && (ti === -1 || alternate < ti)) {
          ti = alternate;
        }
      }
      if (lastMatchIdx >= 0 && ti !== next && file.boundaries?.has(next)) {
        score += 2;
        qi += 1;
        continue;
      }
    }
    if (ti === -1) {
      return null;
    }
    const gap = lastMatchIdx === -1 ? 0 : ti - lastMatchIdx - 1;
    score += gap;
    const before = ti > 0 ? lowerPath.charCodeAt(ti - 1) : 0;
    if (before === 47 || before === 46 || before === 45 || (equivalentSeparators && before === 95)) {
      score -= 5;
    }
    lastMatchIdx = ti;
    qi += 1;
  }
  if (
    equivalentSeparators
      ? filenameContainsSeparatorVariant(file.lowerFilename, query) ||
        file.lowerFilename.includes(queryWithoutSeparators ?? query)
      : file.lowerFilename.includes(query)
  ) {
    score -= 100;
    score -= filenamePrefixBonus(file.lowerFilename, query, queryWithoutSeparators);
  }
  return score;
}

type QueryTerm = { text: string; withoutSeparators: string | undefined };

function normalizeQuery(query: string): QueryTerm[] {
  const lower = lowerQuickOpenText(query.trim().replace(/\\/g, '/'));
  return [...new Set(lower.split(/\s+/).map((term) => term.replace(/^(?:\.\/)+(?!$)/, '')))]
    .filter(Boolean)
    .sort()
    .map((text) => ({
      text,
      withoutSeparators: text.includes('-') || text.includes('_') ? text.replace(/[-_]/g, '') : undefined,
    }));
}

function scoreTerms(terms: readonly QueryTerm[], file: PreparedFile): number | null {
  let score = 0;
  for (const { text, withoutSeparators } of terms) {
    let termScore = fuzzyMatchIndexedFile(text, file);
    if (termScore === null && withoutSeparators !== undefined) {
      let fallback = fuzzyMatchIndexedFile(text, file, withoutSeparators);
      if (fallback === null && file.boundaries) {
        const filenameStart = file.lowerPath.lastIndexOf('/', file.lowerPath.length - 2) + 1;
        const parentStart = file.lowerPath.lastIndexOf('/', filenameStart - 2) + 1;
        fallback =
          fuzzyMatchIndexedFile(text, file, withoutSeparators, filenameStart) ??
          fuzzyMatchIndexedFile(text, file, withoutSeparators, parentStart) ??
          (fuzzyMatchIndexedFile(withoutSeparators, file) === null
            ? null
            : matchSeparatorAlternatives(text, file.lowerPath, file.boundaries));
      }
      termScore = fallback === null ? null : fallback + 10;
    }
    if (termScore === null) {
      return null;
    }
    score += termScore;
  }
  return score;
}

const fileNameCollator = new Intl.Collator('en', { numeric: true });
function compareFileNames(a: string, b: string): number {
  const primary = fileNameCollator.compare(a, b);
  if (primary !== 0) {
    return primary;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

type Ranked = { path: string; score: number; inputIndex: number };

function compareRanked(a: Ranked, b: Ranked): number {
  return a.score - b.score || compareFileNames(a.path, b.path) || a.inputIndex - b.inputIndex;
}

function insertRanked(results: Ranked[], path: string, score: number, inputIndex: number, limit: number): void {
  const last = results[limit - 1];
  // Input indexes increase during the scan, so an identical score and path cannot beat the current tail.
  if (last && (score > last.score || (score === last.score && compareFileNames(path, last.path) >= 0))) {
    return;
  }
  const ranked = { path, score, inputIndex };
  let low = 0;
  let high = results.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareRanked(ranked, results[middle]!) < 0) high = middle;
    else low = middle + 1;
  }
  results.splice(low, 0, ranked);
  if (results.length > limit) results.pop();
}

function rankPaths(query: string, paths: readonly string[], limit = QUICK_OPEN_RESULT_LIMIT): Ranked[] {
  if (limit <= 0 || new TextEncoder().encode(query).length > QUICK_OPEN_QUERY_MAX_BYTES) {
    return [];
  }
  const terms = normalizeQuery(query);
  const results: Ranked[] = [];
  if (terms.length === 0) {
    paths.forEach((path, inputIndex) => insertRanked(results, path, 0, inputIndex, limit));
  } else {
    const scanCamel = terms.some((term) => term.withoutSeparators !== undefined);
    for (const file of prepareListing(paths, scanCamel)) {
      const score = scoreTerms(terms, file);
      if (score !== null) insertRanked(results, file.path, score, file.inputIndex, limit);
    }
  }
  return results;
}

// Cache only the latest history for each immutable listing, not a second index of all files.
const listedHistories = new WeakMap<readonly string[], { history: readonly string[]; paths: string[] }>();

function listedHistoryPaths(files: readonly string[], history: readonly string[]): string[] {
  if (history.length === 0) return [];
  const cached = listedHistories.get(files);
  if (cached?.history === history) return cached.paths;

  const missing = new Set(history);
  for (const file of files) {
    if (missing.delete(file) && !missing.size) break;
  }
  // Prefer exact paths. For renamed or differently composed paths, scan once
  // for the first NFC equivalent of each missing non-ASCII history entry.
  const wanted = new Set([...missing].filter((path) => NON_ASCII.test(path)).map(composeQuickOpenText));
  const equivalents = new Map<string, string>();
  for (const file of files) {
    if (!wanted.size) break;
    if (!NON_ASCII.test(file)) continue;
    const composed = file.normalize('NFC');
    if (wanted.delete(composed)) equivalents.set(composed, file);
  }
  const found = new Set<string>();
  for (const path of history) {
    if (!missing.has(path)) {
      found.add(path);
    } else if (NON_ASCII.test(path)) {
      const match = equivalents.get(path.normalize('NFC'));
      if (match !== undefined) found.add(match);
    }
  }
  const paths = [...found];
  listedHistories.set(files, { history, paths });
  return paths;
}

export function rankMentionFiles(query: string, files: readonly string[], history: readonly string[]): string[] {
  const eligibleHistory = listedHistoryPaths(files, history);
  const recent = rankPaths(query, eligibleHistory);
  const recency = new Map(eligibleHistory.map((path, index) => [path, index]));
  recent.sort((a, b) => (recency.get(a.path) ?? 0) - (recency.get(b.path) ?? 0));
  const recentPaths = new Set(recent.map((item) => item.path));
  return [
    ...recent.map((item) => item.path),
    ...rankPaths(query, files)
      .filter((item) => !recentPaths.has(item.path))
      .map((item) => item.path),
  ].slice(0, MENTION_FILE_LIMIT);
}
