import type {
  FileChange,
  GitCommitComparison,
  GitHistoryRequest,
  GitHubProject,
  GitHubPullRequest,
  GitSearchQuery,
  WorkspaceCommit,
} from '../../../../mygo.ts';
import type { GraphFilter } from './git-graph.ts';
import { isGeneratedCodePath, isTestCodePath } from '../../source-control/lib/git-code-paths.ts';
import type { CompareView } from '../../source-control/lib/git-review.ts';

export type GraphHistoryOptions = Pick<GitHistoryRequest, 'dateOrder' | 'hideRemotes'>;
export function graphRequest(
  filter: GraphFilter,
  firstParent: boolean,
  token = '',
  offset = 0,
  options: GraphHistoryOptions = {},
): GitHistoryRequest {
  const scope =
    typeof filter === 'string'
      ? { mode: filter, refs: [] }
      : Array.isArray(filter)
        ? { mode: 'chosen', refs: filter }
        : { mode: 'exclude', refs: filter.exclude };
  return { ...scope, token, offset, ...options, ...(firstParent ? { firstParent: true } : {}) };
}

export function shortDate(time: number) {
  const date = new Date(time * 1000);
  if (!Number.isFinite(date.valueOf())) return '';
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function day(value: string, end: boolean) {
  if (!value) return 0;
  const date = new Date(value + 'T00:00:00');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || shortDate(date.getTime() / 1000) !== value)
    throw new Error('日期请使用 YYYY-MM-DD 格式');
  if (end) date.setDate(date.getDate() + 1);
  return date.getTime() / 1000;
}
export type SearchFields = { author: string; path: string; after: string; before: string; merge: string };
export const noFilters: SearchFields = { author: '', path: '', after: '', before: '', merge: '' };
export function parseGraphSearch(input: string, filters = noFilters): GitSearchQuery {
  const fields = { ...filters };
  const text = input
    .replace(
      /(?:^|\s)(author|path|after|before|is):(?:"([^"]*)"|(\S+))/gi,
      (match: string, name: string, quoted?: string, plain?: string) => {
        const value = quoted ?? plain ?? '';
        if (name.toLowerCase() === 'is') {
          if (value !== 'merge' && value !== 'normal') return match;
          fields.merge = value;
        } else fields[name.toLowerCase() as keyof SearchFields] = value;
        return ' ';
      },
    )
    .trim();
  const after = day(fields.after, false),
    before = day(fields.before, true);
  if (after && before && after >= before) throw new Error('开始日期不能晚于结束日期');
  return { text, author: fields.author.trim(), path: fields.path.trim(), after, before, merge: fields.merge };
}
export function localGraphMatch(item: WorkspaceCommit, query: GitSearchQuery) {
  const author = (item.author + ' ' + item.authorEmail).toLowerCase();
  const body = [author, item.hash, item.message, ...item.refs.map((ref) => ref.id)].join(' ').toLowerCase();
  return (
    (!query.after || item.time >= query.after) &&
    (!query.before || item.time < query.before) &&
    (!query.merge || (query.merge === 'merge') === item.parents.length > 1) &&
    author.includes(query.author.toLowerCase()) &&
    query.text
      .toLowerCase()
      .split(/\s+/)
      .every((word) => body.includes(word))
  );
}

export function comparisonView(result: GitCommitComparison, common: boolean): CompareView {
  const { left, right, base, mergeBase, entries } = result;
  return { kind: 'compare', left, hash: right, base, mergeBase, common: common && !!mergeBase, entries };
}
export function graphTotals(entries: FileChange[]) {
  const groups = { 源码: 0, 测试: 0, 生成: 0 };
  let added = 0,
    removed = 0;
  for (const entry of entries) {
    const group = isGeneratedCodePath(entry.path) ? '生成' : isTestCodePath(entry.path) ? '测试' : '源码';
    groups[group]++;
    added += entry.added;
    removed += entry.removed;
  }
  return { groups, added, removed };
}
export function graphReviewKey(repository: string, base: string, hash: string) {
  return 'work.git-graph.review:' + JSON.stringify([repository, base, hash]);
}
export function graphReviews(raw: unknown) {
  return {
    paths:
      raw && typeof raw === 'object' && 'paths' in raw && Array.isArray(raw.paths)
        ? raw.paths.filter((value): value is string => typeof value === 'string')
        : ([] as string[]),
  };
}
export function graphPulls(project: GitHubProject | undefined, repositoryPath: string) {
  const pulls = new Map<string, GitHubPullRequest[]>();
  if (project?.path === repositoryPath && project.repository)
    for (const pull of project.pulls) {
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(pull.headSha)) continue;
      const key = pull.headSha.toLowerCase();
      const items = pulls.get(key) ?? [];
      items.push(pull);
      pulls.set(key, items);
    }
  return pulls;
}

export function graphLayout(raw: unknown) {
  const prefs = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const number = (key: string, initial: number, min: number, max: number) => {
    const n = prefs[key];
    return typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : initial;
  };
  return {
    width: number('width', 320, 250, 1600),
    fileRatio: number('fileRatio', 0.36, 0.1, 0.85),
    dateOrder: prefs['dateOrder'] !== false,
    hideRemotes: prefs['hideRemotes'] === true,
    compact: prefs['compact'] !== false,
    preview: prefs['preview'] !== false,
    ratio: number('ratio', 0.4, 0.15, 0.85),
    collapsed: prefs['collapsed'] === true,
    firstParent: prefs['firstParent'] === true,
    author: prefs['author'] !== false,
    date: prefs['date'] === true,
    hash: prefs['hash'] !== false,
    authorWidth: number('authorWidth', 158, 60, 360),
    dateWidth: number('dateWidth', 86, 80, 180),
    hashWidth: number('hashWidth', 78, 68, 180),
    graphWidth: number('graphWidth', 96, 44, 640),
  };
}

// Measure the editor group, since the workbench sidebars can take up most of a window.
export function graphPanels(width: number, prefs: ReturnType<typeof graphLayout>) {
  const filesMax = Math.min(900, width - 280 - 4);
  const files = prefs.preview && filesMax >= 250 ? Math.max(250, Math.min(filesMax, Math.round(width * prefs.fileRatio))) : 0;
  return { files, filesMax };
}

export function graphColumns(width: number, prefs: ReturnType<typeof graphLayout>, maxGraph: number) {
  const room = Math.max(0, width - 20);
  const hash = prefs.hash && room >= 225 + prefs.hashWidth;
  const author = prefs.author && room >= 300 + (hash ? prefs.hashWidth : 0) + prefs.authorWidth;
  const date = prefs.date && room >= 300 + (hash ? prefs.hashWidth : 0) + (author ? prefs.authorWidth : 0) + prefs.dateWidth;
  const available = room - (date ? prefs.dateWidth : 0) - (author ? prefs.authorWidth : 0) - (hash ? prefs.hashWidth : 0);
  const graph = Math.max(0, Math.min(maxGraph, prefs.graphWidth, Math.floor(available * 0.24)));
  const template = [
    graph + 'px',
    'minmax(0,1fr)',
    hash && prefs.hashWidth + 'px',
    author && prefs.authorWidth + 'px',
    date && prefs.dateWidth + 'px',
  ]
    .filter(Boolean)
    .join(' ');
  return { author, date, hash, graph, description: available - graph, template };
}
