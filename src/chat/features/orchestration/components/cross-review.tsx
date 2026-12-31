import { useState } from 'react';
import type { ReviewPlan, WorkerTask } from '@/mygo';
import { useShell } from '../../../store';
import { Input } from '../../../ui/input';
import { Checkbox } from '../../../ui/checkbox';
import { Button } from '../../../ui/button';
import { SelectField } from '../../../ui/select';
const labels = { reviewer: '审查者', tester: '测试者', coordinator: '协调者', implementer: '实现者' };
export function ReviewOptions({
  task,
  disabled,
  submit,
}: {
  task: WorkerTask;
  disabled: boolean;
  submit: (plan: ReviewPlan) => void;
}) {
  const { shell } = useShell();
  const models = (['claude', 'pi', 'codex'] as const).flatMap((agent) =>
    shell.catalog[agent].map((m) => ({ agent, model: m.value })),
  );
  const readers = models.filter((m) => m.agent !== 'codex');
  const initial = readers[0] ?? { agent: '', model: '' };
  const [plan, set] = useState<ReviewPlan>({
    reviewer: initial,
    tester: readers.find((m) => m.agent !== initial.agent) ?? initial,
    coordinator: initial,
    implementer: models.find((m) => m.agent === task.agent && m.model === task.model) ?? initial,
    repairs: 2,
    edit: false,
    minutes: 15,
    tokens: 100000,
  });
  return (
    <details className="text-xs">
      <summary className="cursor-pointer">交叉审查</summary>
      <p className="text-muted-foreground my-2">
        审查者仅接收当前差异。测试者分析已确认命令的输出，协调者汇总。每轮按实际回执核对预算，未知用量转人工。
      </p>
      {!readers.length ? (
        <p role="alert">请先配置 Claude 或 Pi 的只读模型。</p>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2">
            {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
              <label key={key}>
                {labels[key]}
                <SelectField
                  label={labels[key]}
                  className="w-full"
                  value={JSON.stringify(plan[key])}
                  options={(key === 'implementer' ? models : readers).map((m) => ({
                    label: m.agent + ' · ' + m.model,
                    value: JSON.stringify(m),
                  }))}
                  change={(v) => set({ ...plan, [key]: JSON.parse(v) })}
                />
              </label>
            ))}
            {(['minutes', 'tokens', 'repairs'] as const).map((k, i) => (
              <label key={k}>
                {['时限（分钟）', 'Token 预算', '最大修复轮数'][i]}
                <Input
                  type="number"
                  min={k === 'repairs' ? 0 : 1}
                  max={[120, 10000000, 2][i]}
                  value={plan[k]}
                  onChange={(e) => set({ ...plan, [k]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>
          <label className="my-2 flex items-center gap-2">
            <Checkbox checked={plan.edit} onCheckedChange={(v) => set({ ...plan, edit: v === true })} />
            允许实现者自动修改文件并重新测试
          </label>
          <Button size="xs" disabled={disabled} onClick={() => submit({ ...plan, repairs: plan.edit ? plan.repairs : 0 })}>
            确认审查计划
          </Button>
        </>
      )}
    </details>
  );
}
