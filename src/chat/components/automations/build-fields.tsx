import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Boxes, ClipboardCheck, LoaderCircle, RefreshCw } from 'lucide-react';
import { PluginService, type AutomationConfig } from '@/mygo';
import type { ActionGrant } from '@/chat/lib/automation-actions';
import { readPlan } from '@/chat/lib/automation-build';
import { useScopedRead } from '@/chat/lib/use-scoped-read';
import type { BuildIntent } from '@/chat/plugins/client';
import { Button } from '@/chat/ui/button';
import { SelectField } from '@/chat/ui/select';
import { Checkbox } from '@/chat/ui/checkbox';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { hint, message } from './shared';

export function BuildSummary({ raw, after = false }: { raw: string | undefined; after?: boolean }) {
  const p = readPlan(raw);
  if (!p) return null;
  const inspect = p.mode === 'inspect';
  const rows = [
    ['类型', p.draft.target.kind === 'project' ? '项目流水线' : '产品流水线'],
    ['作业', p.job],
    ['连接', 'masterlink-ops · ' + p.source],
    ['分支', p.branch],
    ['镜像标签', p.tag],
    ['组件', p.components.join('、')],
    ['目标镜像', p.images.join('、')],
  ];
  return (
    <section
      aria-label="流水线配置"
      className="border-border/70 bg-muted/20 min-w-0 rounded-lg border p-3 text-xs leading-5 wrap-anywhere"
    >
      <div className="mb-2 flex items-start gap-2 text-sm font-medium">
        <Boxes className="mt-0.5 size-4 shrink-0" />
        {after ? '任务成功后构建' : inspect ? '定时巡检' : '流水线构建'} · {p.title}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 select-text">
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {!inspect && (
        <details className="mt-2">
          <summary className="text-muted-foreground cursor-pointer">提交参数（{Object.keys(p.params).length}）</summary>
          <div className="mt-1 font-mono select-text">
            {Object.entries(p.params).map(([k, v]) => (
              <p key={k}>
                {k} = {String(v)}
              </p>
            ))}
          </div>
        </details>
      )}
      <p className={p.deploy ? 'text-status-warning-text mt-2 font-medium' : 'mt-2'}>{p.impact}</p>
    </section>
  );
}

type Source = { draft: unknown } | { presetId: string };
type Mode = 'inspect' | 'build';
export function BuildFields({
  config,
  source,
  grant,
  authorize,
  update,
}: {
  config: AutomationConfig;
  source: BuildIntent['source'] | undefined;
  grant: ActionGrant | undefined;
  authorize: (grant?: ActionGrant) => void;
  update: (patch: Partial<AutomationConfig>) => void;
}) {
  const { pluginAction: action = '', pluginHash: hash = '' } = config;
  const plan = readPlan(config.buildPlan);
  const standalone = config.surface === 'build';
  const [mode, setMode] = useState<Mode>(source?.mode ?? plan?.mode ?? 'build');
  const [selection, pick] = useState<Source | undefined>(() =>
    source ? { draft: source.draft } : plan ? { draft: plan.draft } : undefined,
  );
  const [busy, setBusy] = useState(false),
    [error, fail] = useState(''),
    [revision, refresh] = useState(0);
  const active = useRef<AbortController | null>(null);
  const presets = useScopedRead(
    !source,
    useCallback((signal: AbortSignal) => PluginService.listBuildPresets.with({ signal })(action, hash), [action, hash]),
    revision,
  );
  const load = async (choice: Source | undefined, next: Mode) => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    authorize();
    const defaultName = source && source.draft.target.key + (mode === 'build' ? ' 定时构建' : ' 定时巡检');
    update({
      buildPlan: '',
      ...(source &&
        config.name === defaultName && { name: source.draft.target.key + (next === 'build' ? ' 定时构建' : ' 定时巡检') }),
    });
    setMode(next);
    pick(choice);
    fail('');
    setBusy(!!choice);
    if (!choice) return;
    try {
      const result = await PluginService.previewAutomationBuild.with({ signal: request.signal })(
        action,
        hash,
        JSON.stringify({ mode: next, ...choice }),
      );
      if (request.signal.aborted) return;
      const checked = readPlan(result.plan);
      if (!checked || checked.mode !== next || !result.token) throw new Error('无法核对流水线，请更新构建插件。');
      update({ buildPlan: result.plan, retries: 0 });
      authorize({ token: result.token, confirmed: false, extraConfirmed: false });
    } catch (e) {
      if (!request.signal.aborted) fail(message(e));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  };
  const open = useEffectEvent(() => {
    if (source) void load({ draft: source.draft }, source.mode);
  });
  useEffect(() => {
    open();
    return () => active.current?.abort();
  }, []);
  useEffect(() => {
    if (!grant?.token) return;
    const timer = window.setTimeout(() => {
      authorize();
      fail('核对已过期，请重新核对后再授权。');
    }, 300000);
    return () => window.clearTimeout(timer);
  }, [grant?.token, authorize]);
  const current = selection && 'presetId' in selection ? selection.presetId : '';
  return (
    <div className="grid min-w-0 gap-3 text-xs">
      {standalone && (
        <ToggleGroup
          type="single"
          variant="segmented-card"
          aria-label="流水线操作"
          size="sm"
          spacing={1}
          value={mode}
          onValueChange={(v) => {
            if (v === 'inspect' || v === 'build') void load(selection, v);
          }}
        >
          <ToggleGroupItem value="build">定时构建</ToggleGroupItem>
          <ToggleGroupItem value="inspect">只读巡检</ToggleGroupItem>
        </ToggleGroup>
      )}
      {!source && (
        <div className="flex min-w-0 items-center gap-1">
          <SelectField
            label="常用流水线"
            size="sm"
            className="min-w-0 flex-1"
            value={current}
            disabled={presets.loading || !presets.value?.length}
            placeholder={
              presets.loading ? '读取常用配置…' : selection && 'draft' in selection ? '已保存的流水线配置' : '选择常用流水线'
            }
            options={(presets.value ?? []).map((p) => ({ value: p.id, label: p.name }))}
            change={(id) => void load({ presetId: id }, mode)}
          />
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="刷新常用配置"
            disabled={presets.loading}
            onClick={() => refresh((v) => v + 1)}
          >
            <RefreshCw />
          </Button>
        </div>
      )}
      {presets.error && (
        <p role="alert" className="text-destructive">
          {presets.error}
        </p>
      )}
      {!source && !presets.loading && !presets.error && !presets.value?.length && !selection && (
        <p className={hint}>请先在构建中心选择流水线，配置参数并保存为常用，再刷新此列表。</p>
      )}
      {selection && (
        <div className="flex items-center justify-between gap-2">
          <span className={hint}>
            {busy ? '正在核对作业和参数…' : grant ? '已核对，请在 5 分钟内授权并保存' : '保存前需核对最新配置'}
          </span>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void load(selection, mode)}>
            {busy ? <LoaderCircle className="animate-spin" /> : <ClipboardCheck />}重新核对
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {plan && <BuildSummary raw={config.buildPlan} after={!standalone} />}
      {plan && grant && (
        <>
          <p className={hint}>
            {mode === 'inspect'
              ? '查询最新状态，失败时只保留日志分析结论。'
              : '固定使用以上配置，常用配置的后续修改不会同步。提交结果不明时不会自动重试。'}
            {standalone ? ' 本机 Work 需保持运行，无需打开构建面板或启动智能体。' : ' 仅在原任务成功后触发，结果单独记录。'}
          </p>
          {plan.deploy && (
            <label className="flex items-start gap-2 leading-5">
              <Checkbox
                className="mt-0.5"
                checked={grant.extraConfirmed}
                onCheckedChange={(v) => authorize({ ...grant, extraConfirmed: v === true })}
              />
              我确认此次授权包含或可能包含自动部署
            </label>
          )}
          <label className="flex items-start gap-2 leading-5 font-medium">
            <Checkbox
              className="mt-0.5"
              checked={grant.confirmed}
              onCheckedChange={(v) => authorize({ ...grant, confirmed: v === true })}
            />
            {mode === 'inspect'
              ? '允许此任务在后台只读巡检'
              : standalone
                ? '允许此任务按计划或手动运行时直接提交以上构建'
                : '允许每次任务成功后直接提交以上构建'}
          </label>
        </>
      )}
    </div>
  );
}
