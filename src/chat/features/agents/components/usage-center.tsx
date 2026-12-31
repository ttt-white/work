import { useCallback, useState } from 'react';
import { AppService, type UsageLedger, type UsagePrice } from '@/mygo';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../../../ui/dialog';
import { Input } from '../../../ui/input';
import { Button } from '../../../ui/button';
import { SelectField } from '../../../ui/select';
import { isRemote } from '../../../shared/lib/remote-window';
import { useScopedRead } from '../../../shared/lib/use-scoped-read';
import { csvRows } from '../../../shared/lib/metrics';
import { usageGroups } from '../lib/usage';
import { useShell } from '../../../store';
import { PageState } from '../../../ui/page-state';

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
const policyNames = ['input', 'output', 'cache', 'budget'] as const;
type PolicyName = (typeof policyNames)[number];
const policyLabels = { input: '输入单价', output: '输出单价', cache: '缓存单价', budget: '月预算' };
type PolicyDraft = Partial<Record<PolicyName, { base: number | undefined; text: string }>>;

function PolicyForm({
  data,
  project,
  models,
  writable,
  save,
}: {
  data: UsageLedger;
  project: string;
  models: string[];
  writable: boolean;
  save: (model: string, price: UsagePrice, budget: number) => void;
}) {
  const [name, setName] = useState(data.records.at(-1)?.model ?? '');
  const model = name.trim();
  const [draft, setDraft] = useState<PolicyDraft>({});
  const saved = { ...data.prices[model], budget: data.budgets[project] ?? 0 };
  const value = (field: PolicyName) => draft[field]?.text ?? String(saved[field] ?? '');
  // A revision covers the whole ledger. Only a change to the same edited
  // field needs a decision; unrelated prices and budgets follow the server.
  const conflicts = policyNames.filter((field) => draft[field] && draft[field].base !== saved[field]);
  const applied = conflicts.filter((field) => (value(field) === '' ? undefined : Number(value(field))) === saved[field]);
  if (applied.length) {
    const next = { ...draft };
    for (const field of applied) delete next[field];
    setDraft(next);
  }
  const edit = (field: PolicyName, text: string, keep = false) => {
    const next = { ...draft };
    const previous = draft[field];
    if (text === String(saved[field] ?? '')) delete next[field];
    else next[field] = { base: previous && !keep ? previous.base : saved[field], text };
    setDraft(next);
  };
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (!writable || conflicts.length) return;
        save(
          model,
          { input: Number(value('input')), output: Number(value('output')), cache: Number(value('cache')) },
          Number(value('budget')),
        );
      }}
    >
      <label>
        模型名称
        <Input
          list="usage-models"
          name="model"
          value={name}
          onChange={(event) => {
            const next = event.target.value;
            if (next.trim() !== model && (data.prices[model] || data.prices[next.trim()]))
              setDraft(draft.budget ? { budget: draft.budget } : {});
            setName(next);
          }}
        />
      </label>
      <datalist id="usage-models">
        {models.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>
      {policyNames.map((field) =>
        field === 'budget' && !project ? null : (
          <label key={field}>
            {policyLabels[field]}
            {field === 'budget' && '（0 关闭）'}
            <Input
              className={field === 'budget' ? 'w-28' : 'w-24'}
              type="number"
              step="any"
              min="0"
              required
              name={field}
              value={value(field)}
              onChange={(event) => edit(field, event.target.value)}
            />
          </label>
        ),
      )}
      <Button size="sm" type="submit" disabled={!writable || conflicts.length > 0}>
        保存设置
      </Button>
      {conflicts.map((field) => (
        <div key={field} role="alert" className="flex basis-full flex-wrap items-center gap-2">
          <span>
            {policyLabels[field]}已更新为 {saved[field] ?? '未设置'}，请选择要保留的值。
          </span>
          <Button type="button" variant="outline" size="xs" onClick={() => edit(field, String(saved[field] ?? ''))}>
            使用新值
          </Button>
          <Button type="button" variant="outline" size="xs" onClick={() => edit(field, value(field), true)}>
            保留我的修改
          </Button>
        </div>
      ))}
      <p className="text-muted-foreground basis-full">单价为每百万 Token 的美元费用，缓存读写合并计价。变更仅影响未来记录。</p>
    </form>
  );
}

function Dashboard({ data, refresh, writable }: { data: UsageLedger; refresh: () => void; writable: boolean }) {
  const { shell } = useShell();
  const [group, groupBy] = useState<keyof typeof groups>('agent');
  const [project, select] = useState(shell.workspace.path);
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
          <PolicyForm
            key={project}
            data={data}
            project={project}
            models={models}
            writable={!busy && writable}
            save={(model, price, budget) =>
              void act(async () => {
                await AppService.setUsagePolicy(data.revision, model, price, project, budget);
                refresh();
              })
            }
          />
        </details>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
export default function UsageCenter({ close }: { close: () => void }) {
  const [version, update] = useState(0);
  const [lastSuccess, setLastSuccess] = useState<UsageLedger>();
  const read = useCallback(async (signal: AbortSignal) => {
    const ledger = await load(signal);
    if (!signal.aborted) setLastSuccess(ledger);
    return ledger;
  }, []);
  const { value, error, loading } = useScopedRead(true, read, version, 'usage-ledger');
  const ledger = value ?? lastSuccess;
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
            <Button size="xs" variant="outline" disabled={loading} onClick={refresh}>
              刷新
            </Button>
          </div>
          <DialogDescription className="text-muted-foreground text-xs">
            仅汇总已知用量，缺失分项或价格的记录不计费。排行按 Token 总量排序，周趋势从周一开始。
          </DialogDescription>
        </DialogHeader>
        {loading && <p role="status">{ledger ? '正在刷新用量…' : '加载中…'}</p>}
        {error && (
          <p role="alert">
            {error}
            {ledger ? '。显示上次读取的用量，刷新成功后可保存设置。' : null}
            <Button onClick={refresh}>重试</Button>
          </p>
        )}
        {ledger && <Dashboard data={ledger} refresh={refresh} writable={!loading && !error} />}
      </DialogContent>
    </Dialog>
  );
}
