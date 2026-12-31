import type { GitComparison, GitRemoteStatus } from '../../../../mygo.ts';

export type RemoteKind =
  | 'push'
  | 'publish'
  | 'force_push'
  | 'sync'
  | 'pull'
  | 'fast_forward'
  | 'rebase_base'
  | 'commit_push'
  | 'commit_force_push'
  | 'commit_sync';
export type PrimaryKind = 'stage' | 'commit' | 'push' | 'force_push' | 'pull' | 'sync' | 'publish';
export type CommitAction = RemoteKind | 'stage' | 'commit' | 'fetch';
export type CommitItem<K extends CommitAction = CommitAction> = {
  kind: K;
  label: string;
  title: string;
  disabled?: boolean;
  status?: string;
  tone?: 'active' | 'warning';
};

type Inputs = {
  staged: boolean;
  unstaged: boolean;
  trackedChanges: boolean;
  canCommit: boolean;
  busy: boolean;
  remote: GitRemoteStatus | undefined;
  comparison: Pick<GitComparison, 'base' | 'ahead' | 'behind'> | null;
  rebaseBase: string;
};

const labels = {
  stage: '全部暂存',
  commit: '提交',
  push: '推送',
  publish: '发布分支',
  force_push: '强制推送',
  pull: '拉取',
  sync: '同步',
  fast_forward: '快进',
  rebase_base: '变基到',
  fetch: '获取',
  commit_push: '提交并推送',
  commit_force_push: '提交并强制推送',
  commit_sync: '提交并同步',
};

function item<K extends CommitAction>(
  kind: K,
  title: string,
  options?: Partial<Omit<CommitItem<K>, 'kind' | 'title'>>,
): CommitItem<K> {
  return { kind, label: labels[kind], title, ...options };
}

// The comparison picker measures the base, while push/pull use only the
// effective upstream. An unread or unborn branch has no publish action.
export function commitActions({ staged, unstaged, trackedChanges, canCommit, busy, remote, comparison, rebaseBase }: Inputs) {
  const ready = !!remote?.version;
  const tracked = ready && !!remote.upstream;
  const ahead = tracked ? remote.ahead : 0,
    behind = tracked ? remote.behind : 0;
  const equivalent = tracked && remote.equivalent;
  const suppressed = tracked && remote.suppressPull;
  const forceTwins = tracked && remote.rebasedTwins;
  const pullFirst = tracked && remote.pullFirst && !forceTwins;
  const destination = remote?.upstream || '远程分支';
  const notice = forceTwins
    ? '变基后请强制推送以更新 ' + destination + '。'
    : pullFirst
      ? destination + ' 上有你这次提交的另一个版本。拉取以合并两者，或强制推送以保留你的版本。'
      : '';
  const pushCount = equivalent && comparison?.ahead ? comparison.ahead : ahead;
  const publish = item('publish', '将此分支发布到 origin');
  const push = item(
    'push',
    !tracked
      ? '推送此分支，并在需要时设置上游'
      : equivalent
        ? '尝试常规推送，Git 可能要求强制推送'
        : behind
          ? '推送本地提交，Git 可能要求先同步'
          : '推送 ' + ahead + ' 个提交',
    ahead ? { status: '↑' + ahead, tone: 'active' } : undefined,
  );
  const pull = item('pull', '拉取 ' + behind + ' 个提交', { status: '↓' + behind, tone: 'active' });
  const sync = item('sync', '拉取 ' + behind + ' 个，推送 ' + ahead + ' 个', {
    status: '↓' + behind + ' ↑' + ahead,
    tone: 'active',
  });
  const replace = behind > 0 && !equivalent;
  const force = item(
    'force_push',
    !tracked
      ? '使用 lease 强制推送此分支，并在需要时设置上游'
      : equivalent
        ? '远程只有本地提交的旧副本。使用 lease 强制推送此分支以更新 ' + destination
        : '使用 lease 强制推送 ' + pushCount + ' 个本地提交以更新 ' + destination + (replace ? '，并替换仅存在于远程的提交' : ''),
    replace
      ? { tone: 'warning', status: '替换 ↓' + behind }
      : pushCount
        ? { tone: 'active', status: '↑' + pushCount }
        : undefined,
  );

  function choosePrimary(): CommitItem<PrimaryKind> {
    if (staged) return item('commit', canCommit ? '提交已暂存的更改' : '输入提交信息以进行提交', { disabled: !canCommit });
    if (unstaged) return item('stage', '暂存所有更改');
    if (!ready) return item('commit', '暂存至少一个要提交的文件', { disabled: true });
    if (!tracked) return publish;
    if (equivalent || forceTwins) return force;
    if (pullFirst) return pull;
    if (!suppressed && behind) return ahead ? sync : pull;
    if (!behind && ahead) return push;
    return item('commit', suppressed ? '没有可提交的内容' : '没有可提交的内容，分支已是最新状态', { disabled: true });
  }
  const primary = choosePrimary();
  const rows: CommitItem[] = [];
  const trailing: CommitItem[] = [];
  const add = (row: CommitItem) => {
    if (row.kind !== primary.kind) rows.push(row);
  };
  const waitForPull = { disabled: true, status: '请先拉取' };
  if (!busy && ready) {
    if (canCommit && tracked)
      add(
        equivalent
          ? item('commit_force_push', '提交已暂存的更改并使用 lease 强制推送')
          : item('commit_push', behind ? '提交已暂存的更改并尝试推送' : '提交已暂存的更改并推送'),
      );
    if (pullFirst && (staged || unstaged)) add(item('commit_sync', notice, waitForPull));
    else if (canCommit && tracked && !equivalent && !suppressed) add(item('commit_sync', '提交，然后拉取并推送'));
    const baseBehind = comparison?.base === rebaseBase ? comparison.behind : null;
    if (rebaseBase.startsWith('refs/remotes/') && baseBehind !== 0 && (!trackedChanges || remote.autoStash)) {
      const ref = rebaseBase.slice('refs/remotes/'.length);
      add(
        item(
          'rebase_base',
          staged || unstaged ? '尝试变基，Git 可能要求先提交或储藏（stash）本地更改' : '使用 ' + ref + ' 的最新更改变基',
          {
            label: labels.rebase_base + ' ' + ref,
            ...(baseBehind ? { status: '↓' + baseBehind, tone: 'warning' as const } : {}),
          },
        ),
      );
    }
    if (!suppressed && (!tracked || ahead)) add(push);
    if (behind && !equivalent && (!suppressed || forceTwins)) add(pull);
    if (pullFirst) add(item('sync', notice, waitForPull));
    else if (!suppressed && !equivalent && (ahead || behind)) add(sync);
    if (!suppressed && !equivalent && behind)
      add(
        item(
          'fast_forward',
          ahead ? '尝试快进拉取，Git 可能会拒绝本地提交' : '快进 ' + behind + ' 个提交',
          ahead ? { status: '可能失败', tone: 'warning' } : { status: '↓' + behind, tone: 'active' },
        ),
      );
    if (!tracked) add(publish);
    if (primary.kind !== 'force_push') trailing.push(force);
  }
  trailing.push(item('fetch', '从远程仓库获取最新更改', { disabled: busy }));
  return { primary: { ...primary, disabled: !!primary.disabled || busy }, rows, trailing, notice };
}
