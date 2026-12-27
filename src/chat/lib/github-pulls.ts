import type { GitHubMergeTarget, GitHubProject, GitHubPullRequest, GitHubReadTarget } from '../../mygo.ts';

export const githubSettingsId = 'project-github';
const pullStates: Record<string, string> = { open: '进行中', draft: '草稿', merged: '已合并', closed: '已关闭' };
const reviews: Record<string, string> = { APPROVED: '已批准', CHANGES_REQUESTED: '要求修改', REVIEW_REQUIRED: '待审查' };
const checks: Record<string, string> = {
  SUCCESS: '检查通过',
  FAILURE: '检查失败',
  ERROR: '检查出错',
  PENDING: '检查中',
  EXPECTED: '等待检查',
};

export function repositoryName(repository: string) {
  return repository.replace(/^github\.com\//, '');
}

export function pullStatus(pull: GitHubPullRequest) {
  const state = pullStates[pull.state] ?? pull.state;
  return [state, isOpenPull(pull) && pull.requested ? '待我审查' : reviews[pull.review], checks[pull.checks]]
    .filter(Boolean)
    .join(' · ');
}
export function pullSource(pull: GitHubPullRequest, repository: string) {
  const source =
    pull.headRepository && pull.headRepository.toLowerCase() !== repository.toLowerCase()
      ? repositoryName(pull.headRepository) + ':'
      : '';
  return source + pull.head;
}
export function pullBranch(pull: GitHubPullRequest, repository: string) {
  return pullSource(pull, repository) + ' → ' + pull.base;
}
export function pullTarget(project: GitHubProject, pull: GitHubPullRequest): GitHubReadTarget {
  return { path: project.path, repository: project.repository, number: pull.number, version: pull.version };
}
export function mergeTarget(project: GitHubProject, pull: GitHubPullRequest): GitHubMergeTarget {
  const { path, repository, viewer } = project;
  const { number, head, headRepository, headSha, base } = pull;
  return { path, repository, viewer, number, head, headRepository, headSha, base };
}
export function currentMergePull(project: GitHubProject, target: GitHubMergeTarget) {
  if (
    project.repository !== target.repository ||
    project.path !== target.path ||
    !target.viewer ||
    project.viewer !== target.viewer
  )
    return;
  return project.pulls.find(
    (row) =>
      row.number === target.number &&
      row.state === 'open' &&
      row.head === target.head &&
      row.headRepository === target.headRepository &&
      !!row.headSha &&
      row.headSha === target.headSha &&
      row.base === target.base,
  );
}
export function mergeWarning(state: string) {
  if (!state || state === 'SUCCESS') return '';
  return (checks[state] ?? '部分检查尚未通过') + '，合并前请核对 CI 结果。';
}
export function isOpenPull(pull: GitHubPullRequest) {
  return pull.state === 'open' || pull.state === 'draft';
}
export function pullForBranch(project: GitHubProject | undefined, branch: string, detached = false) {
  if (!project || !branch || detached) return undefined;
  // The backend resolves tracking refs, fork identities and remote names.
  return project.pulls.find((row) => isOpenPull(row) && row.localBranches.includes(branch));
}
export function filterPulls(project: GitHubProject, filter: string, query: string) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return project.pulls.filter((row) => {
    if (filter === 'open' && !isOpenPull(row)) return false;
    if (filter === 'review' && (!row.requested || !isOpenPull(row))) return false;
    if (filter === 'unread' && !row.unread) return false;
    if ((filter === 'merged' || filter === 'closed') && row.state !== filter) return false;
    const text = ['#' + row.number, row.title, '@' + row.author, pullBranch(row, project.repository), pullStatus(row)]
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => text.includes(token));
  });
}
