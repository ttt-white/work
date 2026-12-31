import type { FileChange, GitStageEntry } from '../../../../mygo';

// An older host may expose an index version without supporting checked writes.
export function checkedCommitVersion(rows: FileChange[], version: string | undefined) {
  if (!version || !rows.some((row) => row.staged) || rows.some((row) => row.staged && !row.reviewVersion)) {
    throw new Error('无法核对暂存版本，请刷新或更新电脑端后重试');
  }
  return version;
}

// Send only the versions shown in this render. Never fetch a new version for a pending action.
export function stageEntries(rows: FileChange[], stage: boolean): GitStageEntry[] {
  return rows
    .filter((row) => row.staged !== stage && !row.conflict && row.status !== 'conflicted')
    .map(({ path, reviewVersion }) => {
      if (!reviewVersion) throw new Error('无法核对文件版本，请刷新或更新电脑端后重试');
      return { path, reviewVersion };
    });
}
