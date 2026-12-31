import type { AutomationMetric } from '../../../mygo.ts';
export function csvRows(rows: (string | number)[][]) {
  return rows
    .map((row) =>
      row
        .map((value) => {
          let text = String(value);
          if (typeof value === 'string' && /^\s*[=+@-]/.test(text)) text = "'" + text;
          return '"' + text.replaceAll('"', '""') + '"';
        })
        .join(','),
    )
    .join('\r\n');
}
export function analyzeRuns(input: AutomationMetric[], now: number, days: number) {
  const since = days === 1 ? new Date(now).setHours(0, 0, 0, 0) : now - days * 86400000;
  const rows = [...new Map(input.filter((r) => r.at >= since && r.at <= now).map((r) => [r.id, r])).values()].sort(
    (a, b) => b.at - a.at || b.number - a.number,
  );
  const reasons = new Map<string, number>(),
    daily = new Map<string, number>();
  let success = 0,
    failed = 0,
    skipped = 0,
    streak = 0,
    ended = false,
    ms = 0,
    count = 0;
  for (const r of rows) {
    const date = new Date(r.at).toLocaleDateString();
    daily.set(date, (daily.get(date) ?? 0) + 1);
    if (r.status === 'completed') {
      success++;
      ended = true;
    } else if (r.status === 'dispatch_failed') {
      failed++;
      if (!ended) streak++;
      reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
    } else {
      if (r.status.startsWith('skipped')) skipped++;
      continue;
    }
    if (r.duration >= 0) {
      ms += r.duration;
      count++;
    }
  }
  const rate = (n: number) => (success + failed ? ((n * 100) / (success + failed)).toFixed(1) + '%' : '—');
  return {
    rows,
    success,
    failed,
    skipped,
    streak,
    reasons,
    daily,
    average: count ? Math.round(ms / count) : -1,
    successRate: rate(success),
    failureRate: rate(failed),
  };
}
