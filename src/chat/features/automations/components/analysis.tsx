import { useCallback, useState } from 'react';
import { AppService, type AutomationRun } from '@/mygo';
import { useScopedRead } from '../../../shared/lib/use-scoped-read';
import { analyzeRuns, csvRows } from '../../../shared/lib/metrics';
import { fullTime, statusLabels } from '../lib/automations';
import { Button } from '../../../ui/button';
import { SelectField } from '../../../ui/select';
import { duration } from './runs';
export function Analysis({ id, now, latest }: { id: string; now: number; latest: AutomationRun | undefined }) {
  const [days, period] = useState(7),
    [version, refresh] = useState(0),
    [left, setLeft] = useState(''),
    [right, setRight] = useState(''),
    [notice, report] = useState('');
  const load = useCallback((signal: AbortSignal) => AppService.automationMetrics.with({ signal })(id), [id]);
  const { loading, value: latestMetrics, error } = useScopedRead(true, load, [latest?.id, latest?.status, version].join('/'), id);
  const [lastMetrics, retainMetrics] = useState({ id, value: latestMetrics });
  if (latestMetrics && (lastMetrics.id !== id || lastMetrics.value !== latestMetrics))
    retainMetrics({ id, value: latestMetrics });
  const value = latestMetrics ?? (lastMetrics.id === id ? lastMetrics.value : undefined);
  const failure = error ? (
    <p role="alert">
      {error}
      <Button onClick={() => refresh(version + 1)}>重试</Button>
    </p>
  ) : null;
  if (!value) return failure ?? <p role="status">正在加载统计…</p>;
  const a = analyzeRuns(value, now, days),
    rows = a.rows;
  const options = rows.map((r) => ({ value: r.id, label: '#' + r.number + ' · ' + (statusLabels[r.status] ?? r.status) }));
  const first = rows.find((r) => r.id === left) ?? rows[0],
    second = rows.find((r) => r.id === right) ?? rows.find((r) => r !== first);
  const peak = Math.max(1, ...a.daily.values());
  async function download() {
    const csv = csvRows([
      ['运行编号', '时间', '状态', '耗时毫秒', '原因', 'Token'],
      ...rows.map((r) => [
        r.number,
        new Date(r.at).toISOString(),
        r.status,
        r.duration < 0 ? '' : r.duration,
        r.reason,
        r.tokens,
      ]),
    ]);
    try {
      report((await AppService.exportMetrics('automation', csv)) ? '已导出' : '已取消');
    } catch (e) {
      report(String(e));
    }
  }
  return (
    <section className="rounded-lg border p-3 text-xs" aria-label="运行分析" aria-busy={loading}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-medium">运行分析</h3>
        <SelectField
          label="统计周期"
          className="w-auto"
          value={String(days)}
          options={{ 1: '今日', 7: '最近 7 天', 30: '最近 30 天' }}
          change={(v) => period(Number(v))}
        />
        <Button disabled={!rows.length} onClick={() => void download()} size="sm" variant="outline">
          导出 CSV
        </Button>
      </div>
      {failure}
      {notice && <p role="status">{notice}</p>}
      {!rows.length ? (
        <p className="py-3">此期间暂无已结束的运行</p>
      ) : (
        <>
          <p className="text-muted-foreground my-2">
            可用记录从 {fullTime(rows.at(-1)!.at)} 起，共 {rows.length} 次。比率仅统计成功和失败。
          </p>
          {a.streak >= 2 && (
            <p role="alert" className="text-destructive">
              连续失败 {a.streak} 次
            </p>
          )}
          <div className="flex flex-wrap gap-3 font-medium">
            <span>成功 {a.successRate}</span>
            <span>失败 {a.failureRate}</span>
            <span>跳过 {a.skipped} 次</span>
            <span>平均耗时 {a.average < 0 ? '—' : duration(a.average)}</span>
          </div>
          {[...a.reasons].map(([reason, n]) => (
            <p key={reason}>
              {reason} · {n} 次
            </p>
          ))}
          <div className="my-3 flex h-16 items-end gap-1" aria-label="每日运行次数">
            {[...a.daily].reverse().map(([date, n]) => (
              <div
                key={date}
                title={date + ' · ' + n + ' 次'}
                aria-label={date + ' · ' + n + ' 次'}
                className="bg-primary/60 max-w-12 flex-1 rounded-t"
                style={{ height: Math.max(3, (n / peak) * 100) + '%' }}
              />
            ))}
          </div>
          {first && second && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(12rem,100%),1fr))] gap-2">
              {[first, second].map((r, i) => (
                <div key={i} className="min-w-0">
                  <SelectField label={'对比运行 ' + (i + 1)} options={options} value={r.id} change={i ? setRight : setLeft} />
                  <p className="mt-1">
                    {fullTime(r.at)} · {r.duration >= 0 ? duration(r.duration) : '耗时未知'} · {r.tokens || '—'} Token {r.reason}
                  </p>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
