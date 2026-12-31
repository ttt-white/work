import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useCallback, useState, type ReactNode } from 'react';
import { Download, RefreshCw, Workflow } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { useOperation } from '@/chat/shared/lib/use-operation';
import { Button } from '@/chat/ui/button';
import { Switch } from '@/chat/ui/switch';
import { NumberField } from '@/chat/ui/number-field';
import { cn } from '@/lib/class-names';
import { AppService, type OrchestrationPreferences } from '@/mygo';
import { AgentLabel, localHostName } from '../../automations/components/shared';
import { pageCard } from '../../../shared/components/page-layout';
import { OrchestrationExamples } from './examples';

function WorkerSetting({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div
      data-settings-row=""
      className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-(--work-divider) py-3 [&>button]:shrink-0"
    >
      <div className="min-w-0 flex-1 basis-48 space-y-0.5">
        <p className="work-section-title">{title}</p>
        <p className="text-muted-foreground text-xs leading-relaxed">{description}</p>
      </div>
      {children}
    </div>
  );
}
const statusNames: Record<string, string> = {
  current: '已是最新',
  outdated: '有可用更新',
  missing: '未安装',
  conflict: '需要处理',
};
const load = (signal: AbortSignal) => AppService.readOrchestrationSetup.with({ signal })();
export default function OrchestrationSettings() {
  const [version, bump] = useState(0);
  const refresh = useCallback(() => bump((v) => v + 1), []);
  const { value: setup, loading, error } = useScopedRead(isMyGo(), load, version, 'worker-setup');
  const save = useOperation(refresh),
    busy = loading || save.busy;
  const prefs = setup?.preferences,
    status = setup?.skillStatus ?? '',
    count = setup?.agents.length ?? 0;
  const current = status === 'current';
  function change(patch: Partial<OrchestrationPreferences>) {
    if (prefs) void save.run(() => AppService.saveOrchestrationPreferences({ ...prefs, ...patch }));
  }
  const description = loading
    ? '正在检查已安装的智能体和技能路径…'
    : !count
      ? '未在 PATH 中检测到智能体 CLI。请在设置的智能体页面安装后重新检查。'
      : current
        ? 'Work 内置指南已安装。下方列出各智能体实际读取的技能文件。'
        : status === 'conflict'
          ? '技能文件无法读取或由其他来源管理，已保留原文件。'
          : '可按需安装或更新终端技能，已有的同名文件会保留。';
  const controls = ['工作者嵌套层数上限', '自动关闭已完成的工作者', '允许协调者批准工作者权限'] as const;
  return (
    <div className="space-y-6" data-orchestration-settings="">
      <section data-settings-group="" className={cn(pageCard, 'overflow-hidden px-3')}>
        <div className="py-3">
          <div className="pt-1">
            <div className="flex items-center gap-2">
              <div className="text-muted-foreground flex size-7 shrink-0 items-center justify-center">
                <Workflow className="size-5" />
              </div>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="text-[15px] leading-tight font-semibold">编排技能</h3>
                <span
                  role="status"
                  title={setup?.skillPath}
                  className={cn(
                    'inline-flex h-[22px] items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium',
                    current
                      ? 'border-status-success/40 bg-status-success/10 text-foreground'
                      : 'border-border bg-muted/40 text-muted-foreground',
                  )}
                >
                  <span className={cn('size-1.5 rounded-full', current ? 'bg-status-success' : 'bg-current')} />
                  {statusNames[status] ?? (busy ? '正在检查…' : '不可用')}
                </span>
              </div>
            </div>
            <p className="text-muted-foreground mt-3 text-[13px] leading-snug">
              让终端智能体了解如何用命令行派发任务、传递上下文和报告结果。聊天中的编排已内置指南。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {(status === 'missing' || status === 'outdated') && (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  tooltip={setup?.skillPath ? '安装到 Work 本机技能目录 ' + setup.skillPath : undefined}
                  onClick={() => void save.run(() => AppService.installOrchestrationSkill())}
                >
                  <Download className="size-3.5" />
                  {status === 'missing' ? '安装技能' : '更新技能'}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5"
                disabled={busy || !isMyGo()}
                onClick={() => {
                  save.fail('');
                  refresh();
                }}
              >
                <RefreshCw className={cn('size-3.5', busy && 'animate-spin')} />
                重新检查
              </Button>
            </div>
            {(error || save.error) && (
              <p role="alert" className="text-destructive mt-2 text-xs">
                {error || save.error}
              </p>
            )}
            <div className="mt-3 space-y-1 border-t border-(--work-divider) pt-3">
              <h4 className="text-sm font-medium">智能体覆盖范围</h4>
              <p className="text-muted-foreground text-xs leading-relaxed" title={setup?.agents.join(' · ')}>
                {isMyGo() ? description : '请在桌面应用中检查和管理本机智能体。'}
              </p>
            </div>
            <div className="divide-border/60 mt-3 divide-y">
              {setup?.coverage?.map((row) => (
                <div key={row.agent} className="flex min-w-0 items-center gap-3 py-2 text-xs">
                  <AgentLabel value={row.agent} />
                  <span ref={titleOnOverflow(row.path)} className="text-muted-foreground min-w-0 flex-1 truncate select-text">
                    {row.path}
                  </span>
                  <span className="shrink-0">{statusNames[row.status]}</span>
                  {(row.status === 'missing' || row.status === 'outdated') && (
                    <Button
                      aria-label={'安装或更新 ' + row.agent + ' 的编排技能'}
                      variant="outline"
                      size="xs"
                      disabled={busy}
                      onClick={() => void save.run(() => AppService.installWorkerGuide(row.agent))}
                    >
                      {row.status === 'missing' ? '安装' : '更新'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
            {setup?.warnings?.map((warning) => (
              <p className="text-destructive text-xs" key={warning}>
                {warning}
              </p>
            ))}
          </div>
        </div>
        {prefs && (
          <>
            <WorkerSetting title={controls[0]} description="设置工作者可运行的层数。设为 1 时，只有协调者可以启动工作者。">
              <NumberField
                key={prefs.revision}
                className="text-form h-8 w-24 shrink-0 px-2.5 tabular-nums"
                disabled={busy}
                min={1}
                max={2147483647}
                label={controls[0]}
                value={prefs.nestedWorkerMaxDepth}
                onChange={(n) => {
                  if (n && n !== prefs.nestedWorkerMaxDepth) change({ nestedWorkerMaxDepth: n });
                }}
              />
            </WorkerSetting>
            <WorkerSetting
              title={controls[1]}
              description="工作者完成任务 2 分钟后关闭其终端或聊天，除非你选择“保持打开”。有新工作时会重新计时。"
            >
              <Switch
                aria-label={controls[1]}
                checked={prefs.workerAutoReleaseEnabled}
                disabled={busy}
                onCheckedChange={(workerAutoReleaseEnabled) => change({ workerAutoReleaseEnabled })}
              />
            </WorkerSetting>
            <WorkerSetting
              title={controls[2]}
              description={
                '协调者可以批准 ' + localHostName + ' 上工作者的请求并说明原因。你仍可允许或拒绝，以最先给出的回答为准。'
              }
            >
              <Switch
                aria-label={controls[2]}
                checked={prefs.coordinatorApprovalsEnabled}
                disabled={busy}
                onCheckedChange={(coordinatorApprovalsEnabled) => change({ coordinatorApprovalsEnabled })}
              />
            </WorkerSetting>
          </>
        )}
      </section>
      <OrchestrationExamples />
    </div>
  );
}
