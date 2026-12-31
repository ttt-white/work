import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, RefreshCw } from 'lucide-react';
import { AppService, events, type UsageQuery, type UsageSnapshot, type UsageTotals } from '@/mygo';
import { Button } from '../../../ui/button';
import { Badge } from '../../../ui/badge';
import { Input } from '../../../ui/input';
import { SelectField } from '../../../ui/select';
import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group';
import { useScopedRead } from '../../../shared/lib/use-scoped-read';
import {
  defaultUsageQuery,
  sourceLabels,
  sourceStatuses,
  usageCoverage,
  usageCSV,
  usageDimensions,
  usageLabel,
  usagePeriods,
  usageValue,
  type UsageMetric,
} from '../lib/usage-stats';
import { pageCard } from '../../../shared/components/page-layout';
import { SettingsCard } from '../../settings/components/settings-layout';
import { UsageChart } from './usage-chart';
import { cn } from '@/lib/class-names';

const UsageCenter = lazy(() => import('./usage-center'));
const metrics: { key: UsageMetric; label: string; hint: string }[] = [
  { key: 'total', label: 'Token 总量', hint: '输入（含缓存）与输出之和；仅汇总来源报告的数值。' },
  { key: 'input', label: '输入', hint: '包含未缓存输入、缓存读取与缓存写入。' },
  { key: 'output', label: '输出', hint: '包含已报告的推理 Token，避免重复相加。' },
  { key: 'cacheRead', label: '缓存读取', hint: '从缓存命中的输入 Token。' },
  { key: 'cacheWrite', label: '缓存写入', hint: '写入缓存的输入 Token；未报告时显示未知。' },
  { key: 'requests', label: '模型请求', hint: '实际模型请求数，一次对话可以有多次请求；缺少日志时未知。' },
];
function Stat({ totals, metric }: { totals: UsageTotals; metric: (typeof metrics)[number] }) {
  return (
    <div className={cn(pageCard, 'flex min-w-0 flex-col gap-1.5 p-3')} title={metric.hint}>
      <span className="text-muted-foreground text-xs">{metric.label}</span>
      <strong
        className="text-foreground truncate text-xl font-semibold tracking-tight tabular-nums"
        title={usageValue(totals, metric.key)}
      >
        {usageValue(totals, metric.key, true)}
      </strong>
      <span className="text-muted-foreground truncate text-[11px]">{usageCoverage(totals, metric.key)}</span>
    </div>
  );
}
export default function AgentUsage({ active = true }: { active?: boolean }) {
  const lastScan = useRef(0);
  const [query, setQuery] = useState<UsageQuery>(defaultUsageQuery);
  const [version, refresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [costs, showCosts] = useState(false);
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden');
  const [metadata, setMetadata] = useState<{ value: UsageSnapshot; query: UsageQuery }>();
  const scope = JSON.stringify(query);
  const valid = query.period !== 'custom' || Boolean(query.start && query.end && query.start <= query.end);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const next = await AppService.readUsageStats.with({ signal })(query);
      if (!signal.aborted) setMetadata({ value: next, query });
      return next;
    },
    [query],
  );
  const { value, error, loading } = useScopedRead(valid, load, version, scope);
  const data = value ?? metadata?.value;
  const displayQuery = value ? query : (metadata?.query ?? query);
  const scan = useCallback(async (signal?: AbortSignal) => {
    if (signal?.aborted) return;
    setRefreshing(true);
    lastScan.current = Date.now();
    try {
      await AppService.refreshUsageSources.with(signal ? { signal } : {})();
      if (!signal?.aborted) {
        setNotice('');
        refresh((v) => v + 1);
      }
    } catch (e) {
      if (!signal?.aborted) setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    if (Date.now() - lastScan.current >= 30_000) void Promise.resolve().then(() => scan(controller.signal));
    const off = events.usageChanged.on(() => refresh((v) => v + 1));
    const visibility = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', visibility);
    return () => {
      controller.abort();
      off();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [scan, active]);
  useEffect(() => {
    if (!visible || !active) return;
    const timer = window.setInterval(() => void scan(), 30_000);
    return () => window.clearInterval(timer);
  }, [visible, scan, active]);
  useEffect(() => {
    if (!visible || !active || !data?.scan.scanning) return;
    const timer = window.setInterval(() => refresh((v) => v + 1), 5000);
    return () => window.clearInterval(timer);
  }, [visible, data?.scan.scanning, active]);
  const change = (key: keyof UsageQuery, value: string) => setQuery((q) => ({ ...q, [key]: value }));
  const options = data;
  const busy = refreshing || Boolean(data?.scan.scanning);
  async function exportCSV() {
    if (!data) return;
    setExporting(true);
    try {
      setNotice((await AppService.exportMetrics('usage', usageCSV(data, query))) ? 'CSV 已导出' : '已取消导出');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  }
  return (
    <div
      id="agent-usage"
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-5 outline-none"
      aria-label="Token 用量"
      aria-busy={loading}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">Token 用量</h2>
            <span className="flex size-4 items-center justify-center" aria-hidden="true">
              {loading && data && <Loader2 className="text-muted-foreground size-3.5 animate-spin" />}
            </span>
            <span role="status" className="sr-only">
              {loading && data ? '正在更新用量' : ''}
            </span>
          </div>
          <p className="text-muted-foreground mt-1 text-xs">Work 内调用与本机历史，按请求去重统计。</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost-muted" size="sm" onClick={() => showCosts(true)}>
            单价与预算
          </Button>
          <Button variant="outline" size="sm" onClick={() => void scan()} disabled={busy} aria-label="刷新用量">
            {busy ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <RefreshCw data-icon="inline-start" />}刷新
          </Button>
          <Button variant="outline" size="sm" onClick={() => void exportCSV()} disabled={!data || loading || exporting}>
            <Download data-icon="inline-start" />
            导出 CSV
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-3">
        <ToggleGroup
          type="single"
          size="xs"
          variant="outline"
          value={query.period}
          onValueChange={(v) => v && change('period', v)}
          aria-label="用量时间范围"
          className="max-w-full flex-wrap"
        >
          {(['today', '7', '30', '90', 'all', 'custom'] as const).map((key) => (
            <ToggleGroupItem key={key} value={key}>
              {usagePeriods[key]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {query.period === 'custom' && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs">
              开始日期
              <Input
                aria-label="用量开始日期"
                type="date"
                value={query.start}
                onChange={(e) => change('start', e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              结束日期
              <Input
                aria-label="用量结束日期"
                type="date"
                value={query.end}
                min={query.start}
                onChange={(e) => change('end', e.target.value)}
              />
            </label>
            {!valid && (
              <p role="status" className="text-muted-foreground text-xs">
                请选择有效的开始和结束日期。
              </p>
            )}
          </div>
        )}
        <div className="grid min-w-0 grid-cols-2 gap-2 min-[1100px]:grid-cols-4">
          <SelectField
            label="用量智能体"
            value={query.agent}
            options={[
              { value: '', label: '全部智能体' },
              ...(options?.agents ?? []).map((value) => ({ value, label: usageLabel(value, 'agent') })),
            ]}
            change={(v) => change('agent', v)}
          />
          <SelectField
            label="用量模型"
            value={query.model}
            options={[{ value: '', label: '全部模型' }, ...(options?.models ?? []).map((value) => ({ value, label: value }))]}
            change={(v) => change('model', v)}
          />
          <SelectField
            label="用量项目"
            value={query.project}
            options={[{ value: '', label: '全部项目' }, ...(options?.projects ?? []).map((value) => ({ value, label: value }))]}
            change={(v) => change('project', v)}
          />
          <SelectField
            label="用量来源"
            value={query.source}
            options={{ '': '全部来源', ...sourceLabels }}
            change={(v) => change('source', v)}
          />
        </div>
      </div>
      {notice && (
        <p role="status" className="text-muted-foreground text-xs break-words">
          {notice}
        </p>
      )}
      {error && (
        <div role="alert" className="flex items-center gap-2 text-sm">
          <span className="text-destructive">读取用量失败：{error}</span>
          <Button variant="outline" size="sm" onClick={() => refresh((v) => v + 1)}>
            重试
          </Button>
        </div>
      )}
      {loading && !data && (
        <p role="status" className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
          <Loader2 className="size-4 animate-spin" />
          正在读取用量…
        </p>
      )}
      {data && (
        <>
          {(data.warning || data.scan.error) && (
            <p role="alert" className="text-destructive text-xs break-words">
              {data.warning || data.scan.error}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 min-[1100px]:grid-cols-3" aria-label="用量指标">
            {metrics.map((metric) => (
              <Stat key={metric.key} totals={data.totals} metric={metric} />
            ))}
          </div>
          <div className={cn(pageCard, 'flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs')}>
            <span className="text-muted-foreground">
              缓存命中率{' '}
              <strong className="text-foreground ml-2 font-medium tabular-nums">
                {data.totals.cacheHitRate >= 0 ? data.totals.cacheHitRate.toFixed(1) + '%' : '未知'}
              </strong>
            </span>
            <span className="text-muted-foreground">
              缓存读取 ÷ 输入（含缓存） · {data.totals.cacheRecords}/{data.totals.records} 条可计算
            </span>
          </div>
          {!data.totals.records && (
            <p role="status" className="text-muted-foreground py-3 text-sm">
              {busy ? '正在导入本机历史，可稍后查看。' : '当前范围暂无可统计用量。可调整筛选，或查看下方来源状态。'}
            </p>
          )}
          <SettingsCard
            title="用量趋势"
            action={
              <SelectField
                label="用量分组"
                value={query.group}
                options={usageDimensions}
                change={(v) => change('group', v)}
                className="w-auto min-w-28"
              />
            }
          >
            <div className="flex min-w-0 flex-col gap-3 p-3">
              <p className="text-muted-foreground text-[11px]">
                {data.start} — {data.end} · {data.timezone} ·{' '}
                {data.grain === 'month' ? '按月' : data.grain === 'week' ? '按周' : '按日'}
              </p>
              <UsageChart data={data} group={displayQuery.group} />
            </div>
          </SettingsCard>
          <SettingsCard title={usageDimensions[displayQuery.group as keyof typeof usageDimensions] + '排行'}>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs whitespace-nowrap tabular-nums" aria-label="用量排行">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="p-3 text-left font-medium">
                      {usageDimensions[displayQuery.group as keyof typeof usageDimensions]}
                    </th>
                    <th className="p-3 font-medium">Token 总量</th>
                    <th className="p-3 font-medium">占比</th>
                    {displayQuery.group !== 'tokenType' && <th className="p-3 font-medium">实际请求</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.groups.slice(0, 100).map((g) => (
                    <tr key={g.key} className="border-t border-(--work-divider)">
                      <td className="max-w-52 truncate p-3 text-left" title={g.key}>
                        {usageLabel(g.key, displayQuery.group)}
                      </td>
                      <td className="p-3" title={usageCoverage(g.totals, 'total')}>
                        {usageValue(g.totals, 'total')}
                        {g.totals.known['total'] && g.totals.known['total'] < g.totals.records ? '（部分）' : ''}
                      </td>
                      <td className="text-muted-foreground p-3">{data.totals.total > 0 ? g.share.toFixed(1) + '%' : '—'}</td>
                      {displayQuery.group !== 'tokenType' && (
                        <td className="p-3" title={usageCoverage(g.totals, 'requests')}>
                          {usageValue(g.totals, 'requests')}
                          {g.totals.known['requests'] && g.totals.known['requests'] < g.totals.records ? '（部分）' : ''}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {!data.groups.length && <p className="text-muted-foreground px-3 pb-4 text-xs">暂无排行</p>}
              {data.groups.length > 100 && (
                <p className="text-muted-foreground px-3 pb-3 text-xs">显示前 100 项，CSV 包含全部分组。</p>
              )}
            </div>
          </SettingsCard>
          {data.legacy.records > 0 && (
            <SettingsCard title="未关联的 Work 汇总">
              <div className="flex flex-col gap-2 p-3 text-xs">
                <p className="text-muted-foreground">
                  {data.legacy.records} 条旧记录或会话汇总缺少请求标识，无法确认与本机历史是否重叠，未计入上方总量。
                </p>
                <p>已知 Token：{usageValue(data.legacy, 'total')} · 实际请求数：未知</p>
              </div>
            </SettingsCard>
          )}
          {data.undated > 0 && (
            <p className="text-muted-foreground text-xs">{data.undated} 条记录缺少日期，仅在「全部」总量中展示，不绘入趋势。</p>
          )}
          <SettingsCard
            title="数据来源"
            action={
              <span role="status" className="text-muted-foreground text-[11px]">
                {busy
                  ? '正在后台扫描…'
                  : data.scan.updatedAt
                    ? '更新于 ' +
                      new Date(data.scan.updatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
                    : '等待扫描'}
              </span>
            }
          >
            <div className="text-muted-foreground px-3 py-2 text-[11px]">
              本页可见时每 30 秒增量扫描。来源未报告的指标显示未知；历史文件移走后保留已导入统计。
            </div>
            {data.sources.map((s) => (
              <div key={s.agent} className="flex items-start justify-between gap-3 p-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="text-xs font-medium">{s.label}</span>
                  <p className="text-muted-foreground text-[11px] break-words">{s.detail}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <Badge>{sourceStatuses[s.status] ?? s.status}</Badge>
                  {s.records > 0 && (
                    <span className="text-muted-foreground text-[11px]">{s.records.toLocaleString('zh-CN')} 条记录</span>
                  )}
                </div>
              </div>
            ))}
          </SettingsCard>
        </>
      )}
      {costs && (
        <Suspense fallback={<span role="status">正在加载单价与预算…</span>}>
          <UsageCenter close={() => showCosts(false)} />
        </Suspense>
      )}
    </div>
  );
}
