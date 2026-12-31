import { useState } from 'react';
import { AppService, type OrchestrationRequest } from '@/mygo';
import { initialAutomation } from '../../automations/lib/automations';
import { hostStorageKey } from '../../../shared/lib/remote-window';
import {
  fromPlan,
  parseWorkflow,
  presets,
  presetWorkflow,
  expandWorkflow,
  workflowText,
  variables,
  type Workflow,
} from '../lib/workflows';
import { Button } from '../../../ui/button';
import { Input } from '../../../ui/input';
import { Textarea } from '../../../ui/textarea';
import { SelectField } from '../../../ui/select';
import { Decision } from '../../automations/components/shared';
function history(key: string) {
  const data = JSON.parse(localStorage.getItem(key) ?? '[]') as Workflow[];
  if (!Array.isArray(data)) throw new Error('无法读取模板历史');
  return data.map((w) => parseWorkflow(JSON.stringify(w)));
}
export default function Workflows({
  draft,
  apply,
}: {
  draft: OrchestrationRequest;
  apply: (v: Partial<OrchestrationRequest>) => void;
}) {
  const [scope, choose] = useState('project');
  const [name, rename] = useState('');
  const [criteria, requirement] = useState('');
  const [raw, write] = useState('');
  const [values, fill] = useState<Record<string, string>>({});
  const [note, report] = useState('');
  const [preview, view] = useState<Workflow>();
  const [saving, lock] = useState(false);
  const [schedule, ask] = useState<Workflow>();
  const [revision, tick] = useState(0);
  const key = hostStorageKey('work:workflow:v1:' + JSON.stringify(scope === 'project' ? [draft.projectPath] : []));
  let saved: Workflow[] = [];
  let problem = '';
  try {
    saved = history(key);
  } catch (e) {
    problem = String(e);
  }
  const attempt = (fn: () => void) => {
    report('');
    try {
      fn();
    } catch (e) {
      report(String(e));
    }
  };
  function inspect(w: Workflow) {
    view(w);
    rename(w.name);
    requirement(w.criteria);
    write(JSON.stringify(w, null, 2));
    report('');
    fill({});
  }
  async function saveSchedule(w: Workflow) {
    lock(true);
    try {
      const config = {
        ...initialAutomation(draft.projectPath, draft.workspacePath, draft.coordinator.agent),
        enabled: false,
        name: w.name,
        prompt: w.goal,
        workflow: JSON.stringify(w),
      };
      await AppService.saveAutomation('', 0, config);
      report('已创建暂停的工作日 09:00 自动化，可在自动化中心调整和启用');
    } catch (e) {
      report(String(e));
    } finally {
      lock(false);
      ask(undefined);
    }
  }
  return (
    <section className="bg-muted/30 grid min-w-0 gap-2 rounded-lg p-3 text-xs">
      <div className="flex flex-wrap gap-1">
        {presets.map((p) => (
          <Button key={p[0]} size="xs" variant="outline" onClick={() => inspect(presetWorkflow(p, draft.coordinator))}>
            {p[0]}
          </Button>
        ))}
      </div>
      <SelectField label="模板范围" options={{ project: '当前项目', personal: '个人' }} value={scope} change={choose} />
      {problem && <p role="alert">{problem}</p>}
      <div className="flex max-h-28 flex-wrap gap-1 overflow-auto" key={revision}>
        {saved
          .map((w, i) => (
            <Button key={i} size="xs" variant="secondary" onClick={() => inspect(w)}>
              {w.name} · v{saved.slice(0, i + 1).filter((x) => x.name === w.name).length}
            </Button>
          ))
          .reverse()}
      </div>
      <Input aria-label="模板名称" placeholder="模板名称" value={name} onChange={(e) => rename(e.target.value)} />
      <Input aria-label="工作流验收条件" placeholder="验收条件" value={criteria} onChange={(e) => requirement(e.target.value)} />
      <p>
        下方编辑步骤、依赖、模型和并发数。用 {'{{项目}}'}{' '}
        引用项目路径，其他双花括号名称作为参数。模板仅保存聊天步骤，应用后需重新确认权限。
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          onClick={() =>
            attempt(() => {
              const w = fromPlan(draft, name, criteria);
              localStorage.setItem(key, JSON.stringify([...history(key), w]));
              tick((n) => n + 1);
              inspect(w);
              report('已保存新版本');
            })
          }
        >
          保存当前计划为模板
        </Button>
        <Button size="xs" variant="outline" onClick={() => attempt(() => inspect(fromPlan(draft, name, criteria)))}>
          导出当前计划 JSON
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={saving}
          onClick={() =>
            attempt(() => {
              const w = fromPlan(draft, name, criteria);
              if (variables(w).length) throw new Error('请先填写参数并应用模板');
              ask({ ...w, goal: w.goal + (criteria ? '\n验收条件：' + criteria : '') });
            })
          }
        >
          创建自动化
        </Button>
      </div>
      <Textarea
        rows={3}
        aria-label="模板 JSON"
        placeholder="粘贴 JSON 或复制导出内容"
        value={raw}
        onChange={(e) => {
          write(e.target.value);
          view(undefined);
        }}
      />
      <Button variant="outline" size="xs" onClick={() => attempt(() => inspect(parseWorkflow(raw)))}>
        预览导入
      </Button>
      {preview && (
        <div className="grid gap-2 wrap-anywhere">
          <p>
            执行预览 · {preview.goal} · 并发 {preview.concurrency}
          </p>
          {preview.tasks.map((t, i) => (
            <p key={i}>
              {i + 1}. {t.prompt} · {t.agent} {t.model} ·{' '}
              {t.dependsOn.length ? '依赖 ' + t.dependsOn.map((n) => n + 1).join(',') : '独立'} ·{' '}
              {t.when === 'failure' ? '失败时' : t.when === 'always' ? '完成时' : '成功时'}
            </p>
          ))}
          <p>{preview.criteria}</p>
          {variables(preview)
            .filter((k) => k !== '项目')
            .map((k) => (
              <label key={k}>
                {k}
                <Input
                  aria-label={'参数 ' + k}
                  value={Object.hasOwn(values, k) ? values[k] : ''}
                  onChange={(e) => fill({ ...values, [k]: e.target.value })}
                />
              </label>
            ))}
          <Button
            size="xs"
            onClick={() =>
              attempt(() => {
                const expanded = expandWorkflow(preview, values, draft.projectPath);
                const resolved = expandWorkflow({ ...preview, goal: preview.criteria, criteria: '' }, values, draft.projectPath);
                requirement(resolved.goal);
                apply(expanded);
                view(undefined);
                report('已填入下方计划，请检查后再执行');
              })
            }
          >
            应用到编辑器
          </Button>
        </div>
      )}
      {note && <p role="status">{note}</p>}
      {schedule && (
        <Decision
          destructive={false}
          title="创建暂停的工作流自动化？"
          confirm="确认创建"
          busy={saving}
          onCancel={() => ask(undefined)}
          onConfirm={() => void saveSchedule(schedule)}
        >
          <span className="block max-h-[50vh] overflow-auto wrap-anywhere whitespace-pre-wrap">
            {[draft.workspacePath + ' · 工作日 09:00 · 只读聊天', schedule.goal, workflowText(schedule)].join('\n')}
          </span>
        </Decision>
      )}
    </section>
  );
}
