import type { UsageRecord } from '../../../../mygo.ts';
export function cost(r: UsageRecord) {
  if (!r.price || Math.min(r.input, r.output, r.cache) < 0) return null;
  return (r.price.input * r.input + r.price.output * r.output + r.price.cache * r.cache) / 1e6;
}
export function usageGroups(
  records: UsageRecord[],
  field: 'agent' | 'project' | 'task' | 'model' | 'run' | 'day' | 'week' | 'month',
) {
  const groups = new Map<
    string,
    {
      known: Record<string, number>;
      total: number;
      input: number;
      output: number;
      cache: number;
      unknown: number;
      cost: number;
      priced: number;
      count: number;
    }
  >();
  for (const r of new Map(records.map((v) => [v.id, v])).values()) {
    let key: string;
    if (field === 'day' || field === 'week' || field === 'month') {
      const date = new Date(r.at);
      if (field === 'week') date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
      key = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, '0'),
        ...(field === 'month' ? [] : [String(date.getDate()).padStart(2, '0')]),
      ].join('-');
    } else key = r[field] || '未关联';
    const g = groups.get(key) ?? {
      known: {} as Record<string, number>,
      total: 0,
      input: 0,
      output: 0,
      cache: 0,
      unknown: 0,
      cost: 0,
      priced: 0,
      count: 0,
    };
    g.count++;
    if (Math.min(r.input, r.output, r.cache, r.total) < 0) g.unknown++;
    for (const k of ['total', 'input', 'output', 'cache'] as const)
      if (r[k] >= 0) {
        g[k] += r[k];
        g.known[k] = (g.known[k] ?? 0) + 1;
      }
    const value = cost(r);
    if (value !== null) {
      g.cost += value;
      g.priced++;
    }
    groups.set(key, g);
  }
  return [...groups].sort(([a, x], [b, y]) =>
    ['day', 'week', 'month'].includes(field) ? b.localeCompare(a) : y.total - x.total,
  );
}
