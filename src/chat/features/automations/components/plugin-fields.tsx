import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { PluginService, type AutomationConfig } from '@/mygo';
import type { ActionGrant } from '@/chat/features/automations/lib/automation-actions';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Input } from '@/chat/ui/input';
import { hint, message } from './shared';

type Params = Record<string, string | boolean>;
type Plan = { title: string; impact: string; write: boolean; params: Params };
function read(raw?: string): Plan | undefined {
  if (!raw) return;
  try {
    const p = JSON.parse(raw) as Plan;
    if (
      typeof p.title === 'string' &&
      typeof p.impact === 'string' &&
      typeof p.write === 'boolean' &&
      p.params &&
      typeof p.params === 'object' &&
      !Array.isArray(p.params) &&
      Object.values(p.params).every((v) => typeof v === 'boolean' || typeof v === 'string')
    )
      return p;
  } catch {
    return;
  }
  return undefined;
}
export function PluginSummary({ config }: { config: AutomationConfig }) {
  const plan = read(config.pluginPlan);
  if (!plan) return null;
  return (
    <section
      aria-label="插件动作详情"
      className="bg-muted/30 grid min-w-0 gap-1 rounded-lg border p-3 text-xs leading-5 wrap-anywhere"
    >
      <strong>
        {config.surface === 'plugin' ? '定时执行' : '任务成功后执行'} · {plan.title}
      </strong>
      <span className={hint}>{config.pluginAction}</span>
      {Object.entries(plan.params).map(([k, v]) => (
        <div key={k}>
          {k} = {String(v)}
        </div>
      ))}
      <p className={plan.write ? 'text-status-warning-text' : ''}>
        {plan.write ? '写入或外部操作' : '只读'} · {plan.impact}
      </p>
    </section>
  );
}
export function PluginFields({
  config,
  label,
  initial,
  grant,
  authorize,
  update,
}: {
  config: AutomationConfig;
  label: string;
  initial: Params | undefined;
  grant: ActionGrant | undefined;
  authorize: (grant?: ActionGrant) => void;
  update: (patch: Partial<AutomationConfig>) => void;
}) {
  const plan = read(config.pluginPlan);
  const [params, setParams] = useState<Params>(() => initial ?? plan?.params ?? {});
  const [busy, setBusy] = useState(false),
    [error, fail] = useState('');
  const current = useRef<AbortController | null>(null);
  const preview = async () => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    authorize();
    setBusy(true);
    fail('');
    try {
      const result = await PluginService.previewPluginAutomation.with({ signal: request.signal })(
        config.pluginAction ?? '',
        config.pluginHash ?? '',
        JSON.stringify(params),
      );
      if (request.signal.aborted) return;
      const p = read(result.plan);
      if (!result.token || !p) throw Error('插件未返回有效的动作预览');
      setParams(p.params);
      update({ pluginPlan: result.plan, retries: 0 });
      authorize({ token: result.token, confirmed: true, extraConfirmed: p.write });
    } catch (e) {
      if (!request.signal.aborted) fail(message(e));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  };
  const open = useEffectEvent(() => {
    void preview();
  });
  const input = JSON.stringify(params);
  useEffect(() => {
    const timer = window.setTimeout(() => open(), 200);
    return () => {
      window.clearTimeout(timer);
      current.current?.abort();
    };
  }, [input]);
  useEffect(() => {
    if (!grant?.token) return;
    const timer = window.setTimeout(() => {
      open();
    }, 300000);
    return () => clearTimeout(timer);
  }, [grant?.token, authorize]);
  const change = (key: string, value: string | boolean) => {
    authorize();
    fail('');
    update({ pluginPlan: '' });
    setParams({ ...params, [key]: value });
  };
  return (
    <div className="grid min-w-0 gap-3 text-xs">
      <strong>{label}</strong>
      {Object.entries(params).map(([key, value]) => (
        <label key={key} className="flex min-w-0 items-center gap-2 wrap-anywhere">
          {key}
          {typeof value === 'boolean' ? (
            <Checkbox disabled={busy} checked={value} onCheckedChange={(v) => change(key, v === true)} />
          ) : (
            <Input className="min-w-0 flex-1" disabled={busy} value={value} onChange={(e) => change(key, e.target.value)} />
          )}
        </label>
      ))}
      <div className="flex items-center justify-between gap-2">
        <span className={hint}>{busy ? '正在核对插件动作…' : grant ? '已核对，可直接保存' : '正在准备执行参数'}</span>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void preview()}>
          重新核对
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <PluginSummary config={config} />
      {plan && grant && (
        <>
          <p className={hint}>使用已核对的参数，需本机 Work 保持运行。不会向动作传递原任务的提示词或输出。</p>
        </>
      )}
    </div>
  );
}
