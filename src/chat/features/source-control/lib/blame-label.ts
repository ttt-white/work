import type { BlameCommit } from '../../../../mygo.ts';

export function blameLabel(commit: BlameCommit | null, now = Date.now()) {
  if (!commit) return '未提交的更改';
  const seconds = Math.round((commit.time * 1000 - now) / 1000);
  const format = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
  for (const [count, unit] of [
    [31536000, 'year'],
    [2592000, 'month'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ] as const) {
    if (Math.abs(seconds) >= count) return commit.author + '，' + format.format(Math.trunc(seconds / count), unit);
  }
  return commit.author + '，刚刚';
}

export function blameDetails(commit: BlameCommit) {
  const author = commit.email ? commit.author + ' <' + commit.email + '>' : commit.author;
  const date = new Date(commit.time * 1000).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  return [author, date + ' · ' + commit.hash.slice(0, 8), commit.subject];
}
