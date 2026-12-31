export const branchSettingsKey = 'work.source-control.branch-naming';
export const prefixStrategies = { 'git-username': 'Git 用户名', custom: '自定义', none: '无' };
export type BranchPrefix = keyof typeof prefixStrategies;

export function readBranchSettings(raw: unknown) {
  const saved = raw as {
    branchPrefix?: unknown;
    branchPrefixCustom?: unknown;
    autoRenameBranchFromWork?: unknown;
    branchNamePrompt?: unknown;
  } | null;
  const branchPrefix: BranchPrefix =
    saved?.branchPrefix === 'custom' || saved?.branchPrefix === 'none' ? saved.branchPrefix : 'git-username';
  return {
    branchPrefix,
    branchPrefixCustom: typeof saved?.branchPrefixCustom === 'string' ? saved.branchPrefixCustom : '',
    autoRenameBranchFromWork: saved?.autoRenameBranchFromWork !== false,
    branchNamePrompt: typeof saved?.branchNamePrompt === 'string' ? saved.branchNamePrompt : '{basePrompt}',
  };
}

export function normalizeBranchPrefix(raw: string) {
  return raw.trim().split('/').filter(Boolean).join('/');
}
export function invalidBranchPrefix(raw: string, windows: boolean) {
  const value = normalizeBranchPrefix(raw);
  return (
    value.startsWith('-') ||
    value.includes('..') ||
    value.includes('@{') ||
    /[~^:?*[\\]/.test(value) ||
    Array.from(value).some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) ||
    value.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock') || (windows && part.endsWith('.')))
  );
}
export type PickedBranch = { ref: string; branch: string; reuse: boolean; override: string };
export function pickBranch(ref: string): PickedBranch {
  const branch = ref.replace(/^refs\/(heads\/|remotes\/[^/]+\/)/, '');
  return { ref, branch, reuse: true, override: '' };
}
export function worktreeBranchOptions(name: string, pick: PickedBranch | null) {
  if (pick?.reuse) return { branchNameOverride: pick.branch, reuseBranch: true };
  const branchNameOverride = pick ? pick.override.trim() : name.includes('/') ? name.trim() : '';
  return branchNameOverride ? { branchNameOverride } : {};
}
