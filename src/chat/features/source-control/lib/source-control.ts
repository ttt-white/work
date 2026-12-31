import type { FileChange, GitComparison, GitPathStat, WorkspaceCommit, Branch } from '../../../../mygo.ts';
import { validGraphBranch } from '../../git-graph/lib/git-graph.ts';
import { isGeneratedCodePath, isTestCodePath } from './git-code-paths.ts';

export type ChangeScope = 'all' | 'uncommitted' | WorkspaceCommit;
export type ChangeCounts = { added: number; removed: number };
export function countFiles(items: FileChange[]) {
  return new Set(items.map((item) => item.path)).size;
}

export function sourceLineTotals(comparison: GitComparison, entries: FileChange[]) {
  const totals = { added: 0, removed: 0 };
  const parts = { 源码: { ...totals }, 测试: { ...totals }, 已生成: { ...totals } };
  const add = (entry: GitPathStat) => {
    const part = isGeneratedCodePath(entry.path) ? parts.已生成 : isTestCodePath(entry.path) ? parts.测试 : parts.源码;
    totals.added += entry.added;
    totals.removed += entry.removed;
    part.added += entry.added;
    part.removed += entry.removed;
  };
  for (const stat of comparison.tracked) add(stat);
  for (const entry of entries) if (!comparison.head || entry.status === 'untracked') add(entry);
  return { ...totals, parts };
}

export function commitMatches(commit: WorkspaceCommit, filter: string) {
  const query = filter.trim().toLowerCase().normalize('NFC');
  return (
    !query || [commit.subject, commit.author, commit.hash].some((text) => text.toLowerCase().normalize('NFC').includes(query))
  );
}

export function commitMessageRows(message: string) {
  return Math.max(2, message.slice(0, 64 * 1024).split('\n', 12).length);
}

export function branchChoices(branches: Branch[], branch: string, filter: string) {
  const name = filter.trim(),
    query = name.toLowerCase();
  const local = branches.filter((row) => !row.remote);
  if (branch && !local.some((row) => row.name === branch)) local.unshift({ name: branch, remote: false });
  const localNames = new Set(local.map((row) => row.name));
  const remote = branches.filter((row) => row.remote);
  const rank = (label: string) => (label === branch ? 0 : label === name ? 1 : label.toLowerCase().startsWith(query) ? 2 : 3);
  const choices = local
    .filter((row) => row.name.toLowerCase().includes(query))
    .sort((a, b) => rank(a.name) - rank(b.name))
    .slice(0, 50);
  const short = (ref: string) => ref.slice(ref.indexOf('/') + 1);
  const duplicate = localNames.has(name) || remote.some((row) => row.name === name || short(row.name) === name);
  return {
    choices: [
      ...choices,
      ...remote.filter((row) => !localNames.has(short(row.name)) && row.name.toLowerCase().includes(query)),
    ].slice(0, 100),
    createIssue: duplicate ? '分支已存在，请使用其他名称' : validGraphBranch(name) ? '' : '分支名称无效',
  };
}

export function conflictActions(entry: FileChange, available: boolean) {
  if (entry.status !== 'conflicted') return [];
  const deletion = { operation: 'keep-deletion', label: '保留删除' };
  if (!available) return [deletion];
  return entry.conflict === 'DU' || entry.conflict === 'UD'
    ? [{ operation: 'keep-file', label: '保留文件' }, deletion]
    : [{ operation: 'resolve', label: '标记为已解决' }];
}

export function branchOptions(branches: Branch[]) {
  const labels = new Set<string>();
  const duplicate = new Set<string>();
  for (const row of branches) {
    if (labels.has(row.name)) duplicate.add(row.name);
    labels.add(row.name);
  }
  return branches.map(({ name, remote }) => {
    const ref = (remote ? 'refs/remotes/' : 'refs/heads/') + name;
    return { ref, label: duplicate.has(name) || name.startsWith('refs/') ? ref : name };
  });
}

// A literal substring always matches. For segmented queries the tokens match
// the corresponding slash-separated segments, including partial names.
export function searchBaseBranches(branches: Branch[], input: string) {
  if (input.trim().length < 2 || new TextEncoder().encode(input).length > 2048) return [];
  const q = input
    .trim()
    .replace(/[*?[\]\\]/g, '')
    .toLowerCase();
  const tokens = q.split('/').filter(Boolean);
  const leading = q.startsWith('/'),
    trailing = q.endsWith('/');
  const matches = (name: string) => {
    if (name.includes(q)) return true;
    if (!tokens.length || (tokens.length === 1 && !leading && !trailing)) return false;
    const parts = name.split('/');
    const last = parts.length - tokens.length - (trailing ? 1 : 0);
    if (!leading && !trailing && last !== 0) return false;
    for (let start = leading ? 1 : 0; start <= last; start++) {
      if (tokens.every((token, i) => parts[start + i]?.includes(token))) return true;
    }
    return false;
  };
  const rows: Branch[] = [];
  for (const branch of branches) {
    if (branch.remote && /^[^/]+\/HEAD$/.test(branch.name)) continue;
    if (matches(branch.name.toLowerCase())) rows.push(branch);
    if (rows.length >= 20) break;
  }
  return branchOptions(rows);
}
