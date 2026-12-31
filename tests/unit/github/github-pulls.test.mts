import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitHubProject, GitHubPullRequest } from '../../../src/mygo.ts';
import {
  currentMergePull,
  filterPulls,
  mergeTarget,
  mergeWarning,
  pullBranch,
  pullForBranch,
  pullStatus,
  pullTarget,
  repositoryName,
} from '../../../src/chat/features/github/lib/github-pulls.ts';

const repository = 'github.com/team/ui';
const open: GitHubPullRequest = {
  number: 13,
  title: '改进快捷菜单',
  state: 'open',
  author: 'Uma',
  headRepository: repository,
  head: 'feature/menu',
  headSha: 'a'.repeat(40),
  merging: false,
  base: 'main',
  localBranches: ['menu-local'],
  requested: true,
  checks: 'FAILURE',
  review: 'REVIEW_REQUIRED',
  updatedAt: 100,
  activityAt: 120,
  unread: true,
  version: '100/open/REVIEW_REQUIRED/FAILURE/true',
};
const fork = {
  ...open,
  number: 14,
  headRepository: 'github.com/guest/ui',
  title: 'Draft',
  localBranches: [],
  state: 'draft',
  requested: false,
  checks: 'PENDING',
  review: '',
  unread: false,
};
const merged = {
  ...open,
  number: 8,
  localBranches: ['stale'],
  state: 'merged',
  requested: false,
  checks: 'SUCCESS',
  review: 'APPROVED',
};
const closed = { ...merged, number: 2, state: 'closed', requested: true, unread: false };
const project: GitHubProject = {
  path: '/app',
  repository,
  viewer: 'alex',
  problem: '',
  syncedAt: 150,
  nextSync: 300,
  syncing: false,
  notifications: false,
  notificationProblem: '',
  more: false,
  pulls: [open, fork, merged, closed],
};

test('PR 状态和分支文案区分草稿、审查、CI、不同的来源仓库和企业版主机', () => {
  assert.equal(pullStatus(open), '进行中 · 待我审查 · 检查失败');
  assert.equal(pullStatus(fork), '草稿 · 检查中');
  assert.equal(pullStatus(merged), '已合并 · 已批准 · 检查通过');
  assert.equal(
    pullStatus({ ...open, requested: false, review: 'CHANGES_REQUESTED', checks: 'ERROR' }),
    '进行中 · 要求修改 · 检查出错',
  );
  assert.equal(pullBranch(open, repository.toUpperCase()), 'feature/menu → main');
  assert.equal(pullBranch(fork, repository), 'guest/ui:feature/menu → main');
  assert.equal(repositoryName('code.example.com/team/ui'), 'code.example.com/team/ui');
  assert.equal(repositoryName(repository), 'team/ui');
});

test('PR 筛选组合作者、编号、标题、状态和分支，进行中包含草稿，已关闭不计入待审查', () => {
  const numbers = (filter: string, search = '') => filterPulls(project, filter, search).map(({ number }) => number);
  assert.deepEqual(numbers('all', ' @uma   #13 快捷 检查失败'), [13]);
  assert.deepEqual(numbers('open', 'GUEST/UI feature/Menu'), [14]);
  assert.deepEqual(numbers('open'), [13, 14]);
  assert.deepEqual(numbers('unread'), [13]);
  assert.deepEqual(numbers('review'), [13]);
  assert.deepEqual(numbers('all'), [13, 14]);
  assert.deepEqual(numbers('all', '#2'), []);
  assert.deepEqual(numbers('unread', 'Draft'), []);
});

test('分支标记只接受后端确认的本项目打开分支，忽略分离 HEAD、仅同名的 fork 和已合并分支', () => {
  assert.equal(pullForBranch(project, 'menu-local'), open);
  assert.equal(pullForBranch(project, 'feature/menu'), undefined);
  assert.equal(pullForBranch(project, 'menu-local', true), undefined);
  assert.equal(pullForBranch(project, 'stale'), undefined);
  assert.equal(pullForBranch({ ...project, path: '/other', pulls: [fork] }, 'menu-local'), undefined);
  assert.equal(pullForBranch(undefined, 'menu-local'), undefined);
  assert.equal(pullForBranch(project, ''), undefined);
});

test('已读回执绑定项目、仓库、编号和当时显示的版本', () => {
  assert.deepEqual(pullTarget(project, open), { path: '/app', repository, number: 13, version: open.version });
  assert.notDeepEqual(pullTarget(project, open), pullTarget({ ...project, path: '/other' }, open));
  assert.notDeepEqual(pullTarget(project, open), pullTarget(project, { ...open, version: 'new' }));
});

test('合并独立于已读状态，锁定项目、当前账号、目标分支和提交', () => {
  const target = mergeTarget(project, open);
  assert.equal(currentMergePull(project, target), open);
  assert.equal(currentMergePull({ ...project, pulls: [{ ...open, version: 'later', unread: false }] }, target)?.number, 13);
  for (const patch of [
    { path: '/other' },
    { repository: 'github.com/other/ui' },
    { head: 'another/branch' },
    { headRepository: 'github.com/fork/ui' },
    { viewer: 'other' },
    { viewer: '' },
    { base: 'release' },
    { number: 14 },
    { headSha: 'b'.repeat(40) },
  ]) {
    assert.equal(currentMergePull(project, { ...target, ...patch }), undefined);
  }
  for (const state of ['merged', 'closed', 'draft'])
    assert.equal(currentMergePull({ ...project, pulls: [{ ...open, state }] }, target), undefined);
  assert.equal(currentMergePull({ ...project, viewer: '' }, { ...target, viewer: '' }), undefined);
  assert.equal(currentMergePull({ ...project, pulls: [{ ...open, headSha: '' }] }, { ...target, headSha: '' }), undefined);
});

test('合并提示区分检查结果和没有配置检查的仓库', () => {
  assert.equal(mergeWarning('SUCCESS'), '');
  assert.equal(mergeWarning(''), '');
  assert.match(mergeWarning('PENDING'), /检查中/);
  assert.match(mergeWarning('FAILURE'), /检查失败/);
  assert.match(mergeWarning('UNSTABLE'), /尚未通过/);
});
