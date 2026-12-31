import type { AcceptanceRecord, OrchestrationRun } from '../../../../mygo.ts';

const labels: Record<string, string> = {
  working: '执行中',
  pending: '待人工验收',
  running: '验证中',
  passed: '已通过检查，待人工验收',
  manual: '人工核对',
  failed: '验证失败',
  stopped: '已停止',
  interrupted: '验证中断',
  accepted: '已接受',
  rejected: '已拒绝',
  changes: '已要求修改',
  stale: '结果已过期',
};
export const acceptanceStatus = (status: string) => labels[status] ?? status;
export function changeSummary(r: AcceptanceRecord) {
  const total = r.files.reduce((s, f) => ({ added: s.added + f.added, removed: s.removed + f.removed }), {
    added: 0,
    removed: 0,
  });
  return r.files.length + ' 个文件 · +' + total.added + ' / -' + total.removed;
}
export function acceptanceReport(run: OrchestrationRun, index: number, r: AcceptanceRecord, pr: boolean) {
  const w = run.workers[index]!,
    task = run.config.tasks[index]!,
    latest = r.attempts.at(-1);
  const evidence =
    latest?.checks.map(
      (c) =>
        '- ' +
        (c.error || c.exitCode !== 0 ? '失败' : '通过') +
        ' · ' +
        c.command +
        ' · 退出码 ' +
        c.exitCode +
        ' · ' +
        c.durationMs +
        ' ms' +
        (c.error ? ' · ' + c.error : ''),
    ) ?? [];
  const changes = r.files.map(
    (f) => '- ' + f.path + (f.existing ? '（已有修改）' : '') + (f.binary ? ' · 二进制' : ' · +' + f.added + ' / -' + f.removed),
  );
  return [
    pr ? '## 变更说明' : '# 任务交付报告',
    run.config.goal,
    task.prompt,
    w.output || w.error,
    '## 变更范围',
    task.agent + ' · ' + r.branch + ' · 基线 ' + (r.head || '无提交'),
    changeSummary(r),
    ...changes,
    '## 验证与验收',
    acceptanceStatus(r.status),
    r.status === 'stale' ? '以下是旧版本的验证记录，需重新验证。' : '',
    ...evidence,
    evidence.length ? '' : '未运行自动检查',
    ...(latest?.review?.rounds ?? []).flatMap((round) => [
      '### 交叉审查 ' + round.version,
      ...(round.findings ?? []).map((f) => f.severity + ' ' + f.file + ' L' + f.line + ' ' + f.detail),
      round.tests,
      round.summary,
      round.repair,
    ]),
    latest?.review?.problem,
    latest?.reason,
    pr ? '' : '运行 ' + run.id + ' / ' + w.dispatchId + ' · 版本 ' + r.version,
  ]
    .filter(Boolean)
    .join('\n');
}
