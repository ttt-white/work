import { useState } from 'react';
import { AppService, type UsageLedger } from '@/mygo';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { Input } from '../ui/input';
import { Button } from '../ui/button';
import { SelectField } from '../ui/select';
import { isRemote } from '../lib/remote-window';
import { useScopedRead } from '../lib/use-scoped-read';
import { csvRows } from '../lib/metrics';
import { usageGroups } from '../lib/usage';
import { useShell } from '../store';
import { PageState } from '../ui/page-state';

const load = (signal: AbortSignal) => AppService.readUsage.with({ signal })();
const groups = {
  agent: '智能体',
  model: '模型',
  project: '项目',
  task: '任务',
  run: '单次编排',
  day: '按日',
  week: '按周',
  month: '按月',
};
function Dashboard({ data, refresh }: { data: UsageLedger; refresh: () => void }) {
  const { shell } = useShell();
  const [group, groupBy] = useState<keyof typeof groups>('agent');
  const [project, select] = useState(shell.workspace.path);
  const [model, choose] = useState(data.records.at(-1)?.model ?? '');
  const [notice, report] = useState('');
  const [busy, working] = useState(false);
  const models = [...new Set([...data.records.map((r) => r.model), ...Object.keys(data.prices)])];
  const projects = [...new Set([shell.workspace.path, ...data.records.map((r) => r.project)])].filter(Boolean);
  const rows = data.records.filter((r) => !project || r.project === project);
  const [now] = useState(() => new Date());
  const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const totals = usageGroups(
    data.records.filter((r) => r.at >= month),
    'project',
  );
  const table = usageGroups(rows, group).map(([key, g]) => [
    key,
    g.count,
    ...(['total', 'input', 'output', 'cache'] as const).map((k) => (g.known[k] ? g[k] : '未知')),
    g.unknown,
    g.priced ? g.cost.toFixed(6) : '未知',
    g.count - g.priced,
  ]);
  const headers = [groups[group], '次数', '已知总量', '输入', '输出', '缓存', '分项不全', '估算 USD', '未计价'];
  const price = data.prices[model];
  async function act(fn: () => Promise<void>) {
    working(true);
    report('');
    try {
      await fn();
    } catch (e) {
      report(String(e));
    } finally {
      working(false);
    }
  }
  return (
    <>
      {data.warning && <p role="alert">{data.warning}</p>}
      {totals.map(([key, g]) =>
        data.budgets[key] && g.cost >= data.budgets[key]! ? (
          <p key={key} role="alert" className="text-destructive break-all">
            {key} 本月已达预算，估算 {g.cost.toFixed(4)} USD
          </p>
        ) : null,
      )}
      <div className="flex flex-wrap gap-2">
        <SelectField
          className="min-w-36 flex-1"
          label="用量项目"
          value={project}
          options={[{ label: '全部项目', value: '' }, ...projects.map((v) => ({ label: v, value: v }))]}
          change={select}
        />
        <SelectField
          className="w-auto"
          label="用量分组"
          value={group}
          options={groups}
          change={(v) => groupBy(v as keyof typeof groups)}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !table.length}
          onClick={() =>
            void act(async () =>
              report((await AppService.exportMetrics('usage', csvRows([headers, ...table]))) ? '已导出' : '已取消'),
            )
          }
        >
          导出 CSV
        </Button>
      </div>
      {!table.length ? (
        <PageState compact title="暂无用量记录" description="完成聊天后刷新查看。" />
      ) : (
        <div className="max-h-[38vh] overflow-auto">
          <table className="w-full text-right text-xs whitespace-nowrap tabular-nums">
            <thead className="bg-muted sticky top-0">
              <tr>
                {headers.map((v) => (
                  <th key={v} className="p-2 first:text-left">
                    {v}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.map((row) => (
                <tr key={row[0]} className="border-b">
                  {row.map((v, i) => (
                    <td key={i} className="max-w-60 truncate p-2 select-text first:text-left" title={String(v)}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!isRemote && (
        <details>
          <summary className="cursor-pointer">配置模型单价和项目月预算</summary>
          <form
            key={JSON.stringify([project, model])}
            className="mt-3 flex flex-wrap items-end gap-2 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              void act(async () => {
                await AppService.setUsagePolicy(
                  data.revision,
                  String(fields.get('model') ?? '').trim(),
                  {
                    input: Number(fields.get('input')),
                    output: Number(fields.get('output')),
                    cache: Number(fields.get('cache')),
                  },
                  project,
                  Number(fields.get('budget')),
                );
                refresh();
              });
            }}
          >
            <label>
              模型名称
              <Input
                list="usage-models"
                name="model"
                defaultValue={model}
                onChange={(e) => {
                  if (models.includes(e.target.value)) choose(e.target.value);
                }}
              />
            </label>
            <datalist id="usage-models">
              {models.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
            {(['input', 'output', 'cache'] as const).map((k, i) => (
              <label key={k}>
                {['输入', '输出', '缓存'][i]}单价
                <Input className="w-24" type="number" step="any" min="0" required name={k} defaultValue={price?.[k] ?? ''} />
              </label>
            ))}
            {project && (
              <label>
                月预算（0 关闭）
                <Input
                  className="w-28"
                  type="number"
                  step="any"
                  min="0"
                  required
                  name="budget"
                  defaultValue={data.budgets[project] ?? 0}
                />
              </label>
            )}
            <Button size="sm" type="submit" disabled={busy}>
              保存设置
            </Button>
            <p className="text-muted-foreground basis-full">
              单价为每百万 Token 的美元费用，缓存读写合并计价。变更仅影响未来记录。
            </p>
          </form>
        </details>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
export default function UsageCenter({ close }: { close: () => void }) {
  const [version, update] = useState(0);
  const { value, error, loading } = useScopedRead(true, load, version);
  const refresh = () => update((v) => v + 1);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="max-w-4xl text-sm">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="font-medium">成本与用量</DialogTitle>
            <Button size="xs" variant="outline" onClick={refresh}>
              刷新
            </Button>
          </div>
          <DialogDescription className="text-muted-foreground text-xs">
            仅汇总已知用量，缺失分项或价格的记录不计费。排行按 Token 总量排序，周趋势从周一开始。
          </DialogDescription>
        </DialogHeader>
        {loading && <p>加载中…</p>}
        {error && (
          <p role="alert">
            {error}
            <Button onClick={refresh}>重试</Button>
          </p>
        )}
        {value && <Dashboard key={version} data={value} refresh={refresh} />}
      </DialogContent>
    </Dialog>
  );
}
