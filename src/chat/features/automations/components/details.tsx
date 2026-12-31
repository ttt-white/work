import { WorkflowSnapshot } from './workflow-snapshot';
import { Analysis } from './analysis';
import { RunFiles } from '@/chat/features/files/lib/conversation-files';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/chat/ui/collapsible';
import { Fragment, useCallback, useId, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, ChevronDown, Monitor, ChevronLeft, ChevronRight, Copy, LoaderCircle } from 'lucide-react';
import {
  fullTime,
  graceLabels,
  listedAt,
  relativeTime,
  nextRunTime,
  runState,
  statusLabels,
  scheduleLabel,
  shortPath,
  shortTime,
} from '@/chat/features/automations/lib/automations';
import { PluginSummary } from './plugin-fields';
import { BuildSummary } from './build-fields';
import { AGENT_ORDER, AGENT_NAMES } from '@/chat/data';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { AppService, type Automation, type AutomationCheck, type AutomationRun } from '@/mygo';
import { ChatMarkdown } from '../../markdown/components/markdown';
import { duration, RecentRuns, triggerLabel, type HistoryProps } from './runs';
import {
  AgentLabel,
  DetailTitle,
  gutter,
  hint,
  automationHost,
  hostTimeZone,
  message,
  panel,
  RunStatus,
  StatusDot,
} from './shared';

const caption = 'px-3 pt-3 text-xs font-medium text-muted-foreground';
const prose = 'select-text whitespace-pre-wrap wrap-anywhere text-[13px] leading-relaxed';
function Properties({ title, items }: { title: string; items: [string, ReactNode][] }) {
  return (
    <section className={cn(panel, 'min-w-0')}>
      <h3 className={caption}>{title}</h3>
      <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 px-3 py-2 text-[13px]">
        {items.map(([label, value]) =>
          value != null && value !== '' ? (
            <Fragment key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 wrap-anywhere select-text">{value}</dd>
            </Fragment>
          ) : null,
        )}
      </dl>
    </section>
  );
}
function PromptDisclosure({ text }: { text: string }) {
  const body = useRef<HTMLParagraphElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const contentId = useId();
  const [expanded, expand] = useState(false);
  const [overflow, showToggle] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || expanded) return;
    const measure = () => {
      const overflow = el.scrollHeight > el.clientHeight + 1;
      if (!overflow && document.activeElement === toggle.current) el.focus({ preventScroll: true });
      showToggle(overflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);
  return (
    <>
      <div className="relative px-3 py-2">
        <p
          ref={body}
          id={contentId}
          tabIndex={-1}
          className={cn(
            'max-w-[80ch] text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap select-text focus-visible:outline-none',
            !expanded && 'line-clamp-8',
          )}
        >
          {text}
        </p>
        {overflow && !expanded && (
          <div
            aria-hidden
            className="from-background pointer-events-none absolute inset-x-0 bottom-3 h-10 bg-linear-to-t to-transparent"
          />
        )}
      </div>
      {overflow && (
        <div className="border-border/60 border-t px-2 py-1">
          <Button
            ref={toggle}
            size="xs"
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => expand(!expanded)}
          >
            {expanded ? '收起' : '展开全部'}
            <ChevronDown className={cn('transition-transform motion-reduce:transition-none', expanded && 'rotate-180')} />
          </Button>
        </div>
      )}
    </>
  );
}
function TextBlock({ title, text }: { title: string; text: string }) {
  const { actions } = useShell();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      actions.notifyToast('无法写入剪贴板，请选中内容复制');
    }
  };
  return (
    <section className={cn(panel, 'min-w-0')}>
      <div className={cn(caption, 'flex items-center justify-between gap-3 py-1.5 pr-2 pl-4')}>
        <h3>{title}</h3>
        <Button variant="ghost-muted" size="icon-xs" aria-label={'复制' + title} onClick={() => void copy()}>
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      {title === '提示词' ? <PromptDisclosure key={text} text={text} /> : <div className={cn(prose, 'px-3 py-2')}>{text}</div>}
    </section>
  );
}
export function TaskDetail({
  task,
  runs,
  now,
  open,
  all,
  back,
  unavailable,
}: { task: Automation; all: () => void; back: () => void; unavailable: boolean } & HistoryProps) {
  const c = task.config;
  const latest = runs[0];
  const lastAt = latest ? listedAt(latest) : task.lastRunAt;
  const tokens = runs.reduce((sum, run) => sum + run.tokens, 0);
  const lastContent = (
    <>
      <p className="text-muted-foreground text-xs">最后一次运行</p>
      <div
        className={cn(
          'mt-1 flex min-w-0 items-center gap-2 text-base font-semibold',
          latest && runState(latest) === 'failed' && 'text-destructive',
        )}
      >
        {latest && <StatusDot run={latest} />}
        <span className="truncate tabular-nums">
          {latest ? (statusLabels[latest.status] ?? latest.status) : lastAt ? relativeTime(lastAt, now) : '尚未运行'}
        </span>
      </div>
      {!!lastAt && (
        <p className="text-muted-foreground mt-0.5 truncate text-xs tabular-nums" title={fullTime(lastAt)}>
          {latest && relativeTime(lastAt, now) + ' · '}
          {shortTime(lastAt)}
        </p>
      )}
    </>
  );
  return (
    <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto">
      <div className={cn(gutter, 'flex flex-col gap-4 pt-4 pb-6')}>
        <header className="min-w-0">
          <div className="flex min-w-0 items-center gap-2.5">
            <DetailTitle back={back} backLabel="自动化">
              {c.name}
            </DetailTitle>
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
                c.enabled ? 'bg-secondary border-transparent' : 'border-border',
              )}
            >
              {c.enabled && <span className="bg-status-success size-1.5 rounded-full" />}
              {c.enabled ? '已启用' : '已暂停'}
            </span>
          </div>
          <p className="text-muted-foreground mt-1 flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
            <span className="min-w-0 truncate">{scheduleLabel(c.rule)}</span>
            <span aria-hidden>·</span>
            <span className="truncate" title={c.projectPath}>
              {shortPath(c.projectPath)}
            </span>
            <span aria-hidden>·</span>
            <span className="min-w-0 truncate">{automationHost.name}</span>
          </p>
        </header>
        <Analysis key={task.id} id={task.id} latest={latest} now={now} />
        {unavailable && (
          <p role="status" className="border-border bg-muted/50 rounded-md border px-3 py-2 text-sm">
            {c.surface === 'plugin' || c.surface === 'build'
              ? '项目或插件不可用，请检查插件版本和 Worker 信任后重新授权。'
              : '项目、工作区或智能体不可用，请编辑配置或刷新模型。'}
          </p>
        )}
        {latest && runState(latest) === 'failed' && latest.error && (
          <p
            role="alert"
            className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border px-3 py-2 text-sm wrap-anywhere select-text"
          >
            <span className="font-medium">上次运行失败。</span> {latest.error}
          </p>
        )}
        <div className={cn(panel, '@container overflow-hidden')}>
          <div className="grid grid-cols-1 gap-1 p-1 @[30rem]:grid-cols-3">
            {latest ? (
              <Button
                variant="plain"
                className="min-w-0 rounded-md px-3 py-2 text-left transition-colors hover:bg-(--work-active) focus-visible:ring-inset"
                onClick={() => open(latest)}
              >
                {lastContent}
              </Button>
            ) : (
              <div className="min-w-0 px-3 py-2">{lastContent}</div>
            )}
            <div className="min-w-0 px-3 py-2">
              <p className="text-muted-foreground text-xs">下次运行</p>
              <p className="mt-1 text-base font-semibold tabular-nums">
                {!c.enabled ? '已暂停' : task.nextRunAt ? nextRunTime(task.nextRunAt, now) : '—'}
              </p>
              {c.enabled && !!task.nextRunAt && (
                <p
                  className="text-muted-foreground mt-0.5 truncate text-xs tabular-nums"
                  title={fullTime(task.nextRunAt, c.timezone)}
                >
                  {shortTime(task.nextRunAt)}
                </p>
              )}
            </div>
            <div className="min-w-0 px-3 py-2">
              <p className="text-muted-foreground text-xs">预计花费</p>
              <p className="mt-1 text-base font-semibold">{runs.length ? '不可用' : '暂无运行记录'}</p>
              {tokens > 0 && (
                <p className="text-muted-foreground mt-0.5 text-xs tabular-nums">
                  {tokens.toLocaleString()} 个令牌 · {runs.filter((r) => r.tokens > 0).length}/{runs.length} 次运行已报告
                </p>
              )}
            </div>
          </div>
        </div>
        <div className="@container">
          <div className="grid grid-cols-1 gap-4 @4xl:grid-cols-[minmax(0,1fr)_18.75rem]">
            <RecentRuns runs={runs} now={now} open={open} all={all} />
            <div className="@container flex min-w-0 flex-col gap-4 @4xl:col-start-1 @4xl:row-start-1">
              {c.surface !== 'build' && c.surface !== 'plugin' && <TextBlock title="提示词" text={c.prompt} />}
              <PluginSummary config={c} />
              <BuildSummary raw={c.buildPlan} after={c.surface !== 'build'} />
              <WorkflowSnapshot raw={c.workflow} />
              <div className="grid grid-cols-1 gap-4 @xl:grid-cols-2">
                <Properties
                  title="日程"
                  items={[
                    [
                      '重复',
                      <span key="schedule" title={c.timezone || undefined}>
                        {scheduleLabel(c.rule)}
                      </span>,
                    ],
                    ['错过运行宽限期', graceLabels[c.missedRunGraceMinutes] ?? c.missedRunGraceMinutes + ' 分钟'],
                    [
                      '预检查',
                      c.precheck ? (
                        <span key="precheck" title={c.precheck}>
                          已启用，{c.precheckTimeoutSeconds} 秒
                        </span>
                      ) : (
                        '无'
                      ),
                    ],
                  ]}
                />
                <Properties
                  title="执行"
                  items={[
                    [
                      c.surface === 'plugin' || c.surface === 'build' ? '任务类型' : '智能体',
                      <AgentLabel key="agent" value={c.agent} />,
                    ],
                    ['主机', automationHost.name],
                    c.workspaceMode === 'new_per_run'
                      ? [
                          '创建自',
                          <span key="base" className="font-mono text-xs leading-5">
                            {c.baseBranch || '项目默认分支'}
                          </span>,
                        ]
                      : [
                          '运行位置',
                          <span key="workspace" title={c.workspacePath}>
                            {shortPath(c.workspacePath)}
                          </span>,
                        ],
                    [
                      '会话',
                      c.surface === 'plugin' || c.surface === 'build' ? null : c.reuseSession ? '复用上次会话' : '每次新建会话',
                    ],
                    [
                      '额外参数',
                      c.surface === 'terminal' && c.extraAgentArgs ? (
                        <span key="args" className="font-mono text-xs leading-5">
                          {c.extraAgentArgs}
                        </span>
                      ) : null,
                    ],
                  ]}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
function CheckOutput({ title, check }: { title: string; check: AutomationCheck }) {
  return (
    <Collapsible defaultOpen={!!check.error} className={cn(panel, 'p-4')}>
      <CollapsibleTrigger variant="row" className="cursor-pointer text-sm font-medium">
        {title} · {check.timedOut ? '超时' : '退出码 ' + check.exitCode} · {duration(check.durationMs)}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <pre className={cn(prose, 'bg-muted mt-3 rounded-md p-3 font-mono')}>
          {[check.command, check.stdout, check.stderr, check.error].filter(Boolean).join('\n')}
        </pre>
        {check.truncated && <p className={hint}>检查输出过长，已截断。</p>}
      </CollapsibleContent>
    </Collapsible>
  );
}
export function RunDetail({
  run,
  back,
  backLabel,
  siblings,
  action,
  blocked,
  now,
  version,
  onSettled,
  open,
}: {
  run: AutomationRun;
  back: () => void;
  backLabel: string;
  siblings: AutomationRun[];
  action: ReactNode;
  blocked: boolean;
  now: number;
  version: number;
  onSettled: (() => void) | undefined;
  open: (runId: string) => void;
}) {
  const { actions } = useShell();
  const [poll, change] = useState(0),
    [error, setError] = useState(''),
    [opening, setOpening] = useState(false);
  const read = useScopedRead(
    true,
    useCallback((signal: AbortSignal) => AppService.readAutomationRun.with({ signal })(run.id), [run.id]),
    version + ':' + poll,
    run.id,
  );
  const [lastDetail, retainDetail] = useState(read.value);
  if (read.value && read.value !== lastDetail) retainDetail(read.value);
  const d = read.value ?? (lastDetail?.run.id === run.id ? lastDetail : undefined),
    r = d?.run ?? run,
    active = runState(r) === 'running';
  // Remote hosts do not emit a local automationsChanged event. Reconcile
  // the list (including Cancel / Run again) when detail polling finishes.
  const listStillRunning = runState(run) === 'running';
  useEffect(() => {
    if (!active && listStillRunning) onSettled?.();
  }, [active, listStillRunning, onSettled]);
  useEffect(() => {
    if (!active || read.loading) return;
    const timeout = window.setTimeout(() => change((v) => v + 1), read.error ? 3000 : 1000);
    return () => window.clearTimeout(timeout);
  }, [active, read.loading, read.error, poll]);
  const show = async () => {
    if (!d || opening) return;
    setOpening(true);
    setError('');
    try {
      await actions.openAutomationResult(d);
    } catch (cause) {
      setError(message(cause));
      change((v) => v + 1);
    } finally {
      setOpening(false);
    }
  };
  const position = siblings.findIndex((item) => item.id === run.id);
  const older = position >= 0 ? siblings[position + 1] : undefined;
  const newer = siblings[position - 1];
  useEffect(() => {
    if (blocked) return;
    const step = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        document.querySelector('[role="dialog"],[role="menu"],[role="alertdialog"]') ||
        (event.target instanceof Element &&
          event.target.closest('input,textarea,select,[contenteditable],[role="textbox"],[role="listbox"]'))
      )
        return;
      const next = event.key === 'j' ? older : event.key === 'k' ? newer : undefined;
      if (next) {
        event.preventDefault();
        open(next.id);
      }
    };
    window.addEventListener('keydown', step);
    return () => window.removeEventListener('keydown', step);
  }, [blocked, older, newer, open]);
  const { config: c, precheck, setup } = d ?? {};
  const at = listedAt(r);
  const startedLate = r.startedAt && Math.abs(r.startedAt - at) >= 60000;
  const agent = AGENT_ORDER.find((id) => id === r.agent);
  const saved = d?.output.trim() ? d.output : '';
  const checkOutput = [precheck?.stderr.trim(), precheck?.stdout.trim()].filter(Boolean).join('\n\n');
  const failed = runState(r) === 'failed';
  const output = saved || checkOutput || (!failed && r.error) || (!d || active ? '' : '暂无输出。');
  return (
    <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto">
      <div className={cn(gutter, 'flex flex-col gap-4 pt-4 pb-6')}>
        <header className="@container/run-header min-w-0">
          <div className="flex min-w-0 items-center gap-2.5">
            <DetailTitle back={back} backLabel={backLabel}>
              运行 #{r.number}
            </DetailTitle>
            <RunStatus run={r} pill />
            <div className="ml-auto flex shrink-0 items-center gap-2.5">
              {action}
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!older}
                aria-label="更早的运行"
                tooltip="更早的运行 (J)"
                aria-keyshortcuts="J"
                onClick={() => older && open(older.id)}
              >
                <ChevronLeft />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={!newer}
                aria-label="更新的运行"
                tooltip="更新的运行 (K)"
                aria-keyshortcuts="K"
                onClick={() => newer && open(newer.id)}
              >
                <ChevronRight />
              </Button>
            </div>
          </div>
          <div className="text-muted-foreground mt-1 min-w-0 text-sm wrap-anywhere">
            {startedLate ? (
              <>
                计划于 {shortTime(at)} · 开始于 {shortTime(r.startedAt)}（{relativeTime(r.startedAt, now)}）
              </>
            ) : (
              <>
                {shortTime(at)}（{relativeTime(at, now)}）
              </>
            )}
            {' · '}
            {r.surface === 'plugin' ? '插件动作' : r.surface === 'build' ? '流水线' : agent ? AGENT_NAMES[agent] : '历史智能体'}
            {d?.truncated && ' · 最新保存的输出'} · {triggerLabel(r)} ·{' '}
            {d &&
            r.surface !== 'build' &&
            r.surface !== 'plugin' &&
            !active &&
            !!r.workspacePath &&
            (d.terminalId || d.output || r.worktreeId || r.status === 'completed') ? (
              <Button
                variant="plain"
                className="text-foreground rounded-sm wrap-anywhere hover:underline"
                aria-label={d.terminalId ? '接管终端' : '在工作区打开'}
                disabled={opening}
                onClick={() => void show()}
              >
                {r.branch || shortPath(r.workspacePath)}
                <ArrowUpRight className="ml-0.5 inline size-3 align-[-0.125em]" />
              </Button>
            ) : (
              <span>{r.branch || shortPath(r.workspacePath || r.projectPath)}</span>
            )}
            {' · '}
            <span className="inline-block">
              <Monitor aria-hidden className="mr-1 inline size-3.5 align-[-0.15em]" />
              {automationHost.name}
            </span>
            {r.tokens > 0 && <span className="whitespace-nowrap"> · {r.tokens.toLocaleString()} 个令牌</span>}
          </div>
        </header>
        {(error || failed || r.status === 'skipped_needs_interactive_auth') && (
          <p
            role="alert"
            className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border px-3 py-2 text-sm wrap-anywhere select-text"
          >
            {!error && failed && <span className="font-medium">运行失败。</span>} {error || r.error || '未记录失败原因。'}
          </p>
        )}
        {(run.pluginResult || r.pluginResult) && (
          <p role="status" className="border-border bg-muted/40 rounded-md border px-3 py-2 text-sm wrap-anywhere select-text">
            插件动作 · {run.pluginResult ?? r.pluginResult}
          </p>
        )}
        {d?.warning && (
          <p role="status" className="text-sm text-amber-700 select-text dark:text-amber-400">
            {d.warning}
          </p>
        )}
        <section className={cn(panel, 'min-w-0')}>
          <h3 className={caption}>输出</h3>
          <div className="min-w-0 overflow-x-auto px-3 py-2 select-text">
            {read.error ? (
              <div role="alert" className="text-muted-foreground flex items-center gap-2 text-sm wrap-anywhere">
                无法读取完整输出。{read.error}
                <Button size="xs" variant="outline" onClick={() => change((p) => p + 1)}>
                  重试
                </Button>
              </div>
            ) : !d ? (
              <p role="status" className={hint}>
                正在读取运行记录…
              </p>
            ) : null}
            {active && (
              <span role="status" className="text-muted-foreground flex items-center gap-2 text-xs">
                <LoaderCircle className="size-3.5 animate-spin" />
                正在运行…
              </span>
            )}
            {output &&
              (saved && r.surface === 'chat' ? (
                <RunFiles
                  value={{
                    kind: 'automation',
                    runId: r.id,
                    repository: r.projectPath,
                    worktreeId: r.worktreeId,
                    branch: r.branch,
                    blocked,
                  }}
                >
                  <ChatMarkdown content={output} workspacePath={r.workspacePath || r.projectPath} streaming={active} />
                </RunFiles>
              ) : (
                <div className={prose}>{output}</div>
              ))}
            {d?.truncated && <p className={hint}>输出过长，已截断。</p>}
          </div>
        </section>
        {c && (
          <Collapsible>
            <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 text-xs">
              运行信息
              <ChevronDown className="size-3.5 group-data-[state=open]:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 grid min-w-0 gap-4">
              {precheck && <CheckOutput title="运行前检查" check={precheck} />}
              {setup && <CheckOutput title="初始化脚本" check={setup} />}
              {c.surface !== 'build' && c.surface !== 'plugin' && <TextBlock title="本次提示词" text={c.prompt} />}
              <PluginSummary config={c} />
              <BuildSummary raw={c.buildPlan} after={c.surface !== 'build'} />
              <WorkflowSnapshot raw={c.workflow} />
              <Properties
                title="运行信息"
                items={[
                  ['计划时间', fullTime(r.scheduledFor, c.timezone)],
                  ['时区', c.timezone || hostTimeZone],
                  ['开始时间', r.startedAt ? fullTime(r.startedAt) : null],
                  ['结束时间', r.completedAt ? fullTime(r.completedAt) : null],
                  ['耗时', r.startedAt ? duration((r.completedAt || now) - r.startedAt) : null],
                  [
                    r.surface === 'plugin' || r.surface === 'build' ? '任务类型' : '智能体',
                    <AgentLabel key="agent" value={r.agent} />,
                  ],
                  [
                    '打开方式',
                    r.surface === 'plugin' || r.surface === 'build' ? '后台执行' : r.surface === 'chat' ? '聊天' : '终端',
                  ],
                  ['模型', r.surface === 'plugin' || r.surface === 'build' ? null : r.model || '默认模型'],
                  [
                    '令牌用量',
                    r.surface === 'plugin' || r.surface === 'build'
                      ? null
                      : r.tokens
                        ? r.tokens.toLocaleString('zh-CN')
                        : '未报告',
                  ],
                  ['工作区', r.workspacePath || r.projectPath],
                  ['分支', r.branch],
                  [
                    '重跑来源',
                    r.rerunOf ? (
                      <Button variant="plain" className="cursor-pointer underline" onClick={() => open(r.rerunOf)}>
                        查看原运行
                      </Button>
                    ) : null,
                  ],
                  [
                    '复用会话',
                    r.reusedFrom ? (
                      <Button variant="plain" className="cursor-pointer underline" onClick={() => open(r.reusedFrom)}>
                        查看上次运行
                      </Button>
                    ) : null,
                  ],
                ]}
              />
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  );
}
