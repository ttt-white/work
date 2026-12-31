import type { UsageQuery, UsageSnapshot, UsageTotals } from '@/mygo';
import { AGENT_NAMES } from '@/chat/data';
import { csvRows } from '../../../shared/lib/metrics';

export const usagePeriods = { today: '今天', '7': '近 7 天', '30': '近 30 天', '90': '近 90 天', all: '全部', custom: '自定义' };
export const usageDimensions = { agent: '智能体', model: '模型', project: '项目', source: '来源', tokenType: 'Token 类型' };
export const tokenLabels: Record<string, string> = {
  uncached: '未缓存输入',
  output: '输出',
  cacheRead: '缓存读取',
  cacheWrite: '缓存写入',
};
export const sourceLabels: Record<string, string> = { work: 'Work 内调用', local: '本机历史' };
export const sourceStatuses: Record<string, string> = {
  pending: '待扫描',
  ready: '已接入',
  'no-history': '无本机历史',
  unsupported: '格式暂不支持',
  'no-usage': '无可读用量',
  error: '部分读取失败',
};
export function usageLabel(key: string, dimension: string) {
  if (!key) return '未知';
  if (dimension === 'agent') return (AGENT_NAMES as Record<string, string>)[key] ?? key;
  if (dimension === 'source') return sourceLabels[key] ?? key;
  if (dimension === 'tokenType') return tokenLabels[key] ?? key;
  if (dimension === 'project') return key.split(/[\\/]/).filter(Boolean).at(-1) ?? key;
  return key;
}
export type UsageMetric = 'total' | 'input' | 'uncached' | 'output' | 'cacheRead' | 'cacheWrite' | 'requests';
export function usageValue(t: UsageTotals, metric: UsageMetric, compact = false) {
  if (!t.known[metric]) return '未知';
  return new Intl.NumberFormat('zh-CN', compact ? { notation: 'compact', maximumFractionDigits: 2 } : {}).format(t[metric]);
}
export function usageCoverage(t: UsageTotals, metric: UsageMetric) {
  const known = t.known[metric] ?? 0;
  if (!t.records) return '暂无记录';
  return known === t.records ? '完整记录' : known ? '已知部分 · ' + known + '/' + t.records + ' 条' : '来源未报告';
}
export function usageCSV(data: UsageSnapshot, query: UsageQuery) {
  const metrics: UsageMetric[] = ['total', 'input', 'output', 'cacheRead', 'cacheWrite', 'requests'];
  const metricNames = ['总 Token', '输入（含缓存）', '输出', '缓存读取', '缓存写入', '实际请求数'];
  return csvRows([
    ['开始日期', data.start, '结束日期', data.end, '时区', data.timezone],
    [
      '智能体筛选',
      query.agent || '全部',
      '模型筛选',
      query.model || '全部',
      '项目筛选',
      query.project || '全部',
      '来源筛选',
      query.source || '全部',
    ],
    ['统计口径', '请求去重；未知分项不补零；未关联 Work 汇总另列'],
    ['分组', ...metricNames, ...metricNames.map((v) => v + '已知记录数'), '记录数', '缓存命中率', '占比'],
    ...data.groups.map((g) => [
      usageLabel(g.key, query.group),
      ...metrics.map((m) => (g.totals.known[m] ? g.totals[m] : '未知')),
      ...metrics.map((m) => g.totals.known[m] ?? 0),
      g.totals.records,
      g.totals.cacheHitRate >= 0 ? g.totals.cacheHitRate.toFixed(2) + '%' : '未知',
      g.share.toFixed(2) + '%',
    ]),
    [],
    ['时间', '分组', '已知 Token'],
    ...data.series.flatMap((b) =>
      Object.entries(b.values).length
        ? Object.entries(b.values).map(([key, n]) => [b.date, usageLabel(key, query.group), n])
        : [[b.date, '', 0]],
    ),
    [],
    ['未关联 Work 汇总（未计入总量）', ...metrics.map((m) => (data.legacy.known[m] ? data.legacy[m] : '未知'))],
    ['来源智能体', '状态', '说明', '文件数', '导入记录数'],
    ...data.sources.map((s) => [s.label, sourceStatuses[s.status] ?? s.status, s.detail, s.files, s.records]),
  ]);
}
export const defaultUsageQuery: UsageQuery = {
  period: '7',
  start: '',
  end: '',
  agent: '',
  model: '',
  project: '',
  source: '',
  group: 'agent',
};
