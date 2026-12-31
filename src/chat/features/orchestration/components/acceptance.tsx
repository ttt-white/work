import { ReviewOptions } from './cross-review';
import type { ReviewPlan } from '@/mygo';
import { useCallback, useEffect, useState } from 'react';
import { Check, ClipboardCopy, FileDiff, RefreshCw, Square } from 'lucide-react';
import {
  AcceptanceService,
  type AcceptanceDiff,
  type AcceptanceTarget,
  type OrchestrationRequest,
  type OrchestrationRun,
} from '@/mygo';
import { acceptanceReport, acceptanceStatus, changeSummary } from '@/chat/features/orchestration/lib/acceptance';
import { nextWorkerRun, workerElapsed } from '@/chat/features/orchestration/lib/orchestration';
import { useOperation } from '@/chat/shared/lib/use-operation';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { useShell } from '@/chat/store';
import { Badge } from '@/chat/ui/badge';
import { Button } from '@/chat/ui/button';
import { Label } from '@/chat/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/chat/ui/select';
import { Textarea } from '@/chat/ui/textarea';
import { Decision, hint } from '../../automations/components/shared';

type Props = { run: OrchestrationRun; initialTask?: string | undefined; edit: (draft: OrchestrationRequest) => void };
export default function Acceptance({ run, initialTask, edit }: Props) {
  const [selected, select] = useState(
    () => run.workers.find((w) => initialTask && w.taskId === initialTask)?.id ?? run.workers.find((w) => w.dispatchId)?.id ?? '',
  );
  const index = run.workers.findIndex((w) => w.id === selected);
  const worker = run.workers[index];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" data-acceptance="">
      <Select value={selected} onValueChange={select}>
        <SelectTrigger aria-label="验收工作者" className="w-full">
          <SelectValue placeholder="请选择工作者" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {run.workers.map((w, i) => (
              <SelectItem key={w.id} value={w.id}>
                工作者 {i + 1} · {run.config.tasks[i]?.agent} · {run.config.tasks[i]?.prompt.slice(0, 50)}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {worker?.dispatchId && worker.completedAt ? (
        <AcceptanceDetail key={worker.dispatchId} run={run} index={index} edit={edit} />
      ) : (
        <p className={hint}>工作者结束后即可核对交付内容。</p>
      )}
    </div>
  );
}

function AcceptanceDetail({ run, index, edit }: Props & { index: number }) {
  const w = run.workers[index]!;
  const [tick, bump] = useState(0);
  const refresh = useCallback(() => bump((v) => v + 1), []);
  const load = useCallback(
    (signal: AbortSignal) => AcceptanceService.read.with({ signal })(run.id, w.dispatchId!),
    [run.id, w.dispatchId],
  );
  const { value: r, error, loading } = useScopedRead(true, load, tick, w.dispatchId);
  const op = useOperation(refresh);
  const [commands, setCommands] = useState<string>();
  const [reason, setReason] = useState('');
  const [confirmation, confirm] = useState<{ target: AcceptanceTarget; commands: string[]; plan?: ReviewPlan }>();
  const { actions } = useShell();
  useEffect(() => {
    if (loading || error) return;
    const timer = setTimeout(refresh, r?.status === 'running' ? 1000 : 7000);
    window.addEventListener('focus', refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [loading, error, refresh, r?.status]);
  if (!r)
    return (
      <div role="status" className={hint}>
        {error || '正在核对工作区…'}
        {error && (
          <Button variant="outline" size="sm" onClick={refresh}>
            重试
          </Button>
        )}
      </div>
    );
  const input = commands ?? r.commands.join('\n');
  const lines = input
    .split(/\r?\n/)
    .map((c) => c.trim())
    .filter(Boolean);
  const target = { runId: run.id, dispatchId: r.dispatchId, revision: r.revision, version: r.version };
  const running = r.status === 'running';
  const disabled = op.busy || running || !r.version;
  const decided = ['changes', 'rejected', 'accepted'].includes(r.status);
  const decide = (decision: string) =>
    void op
      .run(() => AcceptanceService.decide(target, decision, reason))
      .then((ok) => {
        if (ok && decision === 'changes' && w.status === 'completed') {
          const draft = nextWorkerRun(run, index, !w.takenOver && !w.attached && w.resourceState !== 'transferred');
          draft.goal = '按验收意见修改：' + reason;
          draft.tasks[0]!.prompt = draft.goal;
          edit(draft);
        }
      });
  const copy = (pr: boolean) =>
    void op.run(async () => {
      await navigator.clipboard.writeText(acceptanceReport(run, index, r, pr));
      actions.notifyToast(pr ? '已复制 PR 描述草稿' : '已复制交付报告');
    });
  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1 text-sm">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 flex-1 font-semibold wrap-anywhere">{run.config.goal}</h3>
          <Badge>{acceptanceStatus(r.status)}</Badge>
          <Button variant="ghost-muted" size="icon-xs" aria-label="刷新验收" disabled={loading} onClick={refresh}>
            <RefreshCw />
          </Button>
        </div>
        <p className={hint}>
          {r.branch} · {r.head.slice(0, 10) || '无提交'} · {workerElapsed(w.startedAt, w.completedAt)} · {changeSummary(r)}
        </p>
        {r.status === 'stale' && (
          <p role="alert" className="text-destructive text-xs">
            工作树已变化，请先核对当前差异并重新验证。旧记录保留在下方。
          </p>
        )}
        {r.warning && (
          <p role="alert" className="text-destructive text-xs">
            {r.warning}
          </p>
        )}
      </div>
      {r.delivered && r.version && r.delivered !== r.version && <OriginalDelivery id={run.id} dispatch={r.dispatchId} />}
      <Changes record={r} />
      <section className="flex flex-col gap-2">
        <Label htmlFor="acceptance-commands">项目验收命令</Label>
        <p className={hint}>每行一条，依次在当前工作树运行。遇到失败即停止，每条限时 10 分钟。确认后保存到本机。</p>
        <Textarea
          id="acceptance-commands"
          variant="code"
          rows={3}
          disabled={running}
          placeholder={'pnpm typecheck\ngo test ./...\npnpm build:web'}
          value={input}
          onChange={(e) => setCommands(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            ['类型检查', 'pnpm typecheck'],
            ['Go 单测', 'go test ./...'],
            ['前端单测', 'pnpm test:unit'],
            ['构建', 'pnpm build:web'],
          ].map(([label, c]) => (
            <Button
              key={label}
              variant="secondary"
              size="xs"
              disabled={running || lines.includes(c!)}
              onClick={() => setCommands([...lines, c!].join('\n'))}
            >
              {label}
            </Button>
          ))}
          {running ? (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={op.busy}
              onClick={() => void op.run(() => AcceptanceService.stop(run.id, r.dispatchId, r.revision))}
            >
              <Square data-icon="inline-start" />
              停止验证
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={disabled || !lines.length}
              onClick={() => confirm({ target, commands: lines })}
            >
              {r.attempts.length || r.status === 'stale' ? '重新验证' : '开始验证'}
            </Button>
          )}
        </div>
      </section>
      <ReviewOptions
        task={run.config.tasks[index]!}
        disabled={disabled || !lines.length}
        submit={(plan) => confirm({ target, commands: lines, plan })}
      />
      {confirmation && (
        <Decision
          destructive={false}
          title="确认在本机执行这些命令？"
          confirm="确认执行"
          onCancel={() => confirm(undefined)}
          busy={op.busy}
          onConfirm={() =>
            void op
              .run(() =>
                confirmation.plan
                  ? AcceptanceService.crossReview(confirmation.target, confirmation.commands, confirmation.plan)
                  : AcceptanceService.start(confirmation.target, confirmation.commands),
              )
              .then(() => confirm(undefined))
          }
        >
          <span className="block break-all">{w.workspacePath}</span>
          <code className="mt-2 block max-h-48 overflow-auto whitespace-pre-wrap select-text">
            {confirmation.commands.join('\n')}
          </code>
          {confirmation.plan && (
            <span className="block break-all">
              将向所选模型发送差异和测试日志。
              {confirmation.plan.repairs
                ? '允许修改文件并重复执行上述命令，最多修复 ' + confirmation.plan.repairs + ' 轮'
                : '仅审查，不授权自动修复'}{' '}
              · {confirmation.plan.minutes} 分钟 · {confirmation.plan.tokens} Token
            </span>
          )}
          命令具有本机终端权限，请先核对内容和工作目录。
        </Decision>
      )}
      {r.attempts
        .slice()
        .reverse()
        .map((a, i) => (
          <details key={a.revision} open={i === 0} className="bg-muted/50 rounded-lg p-3 text-xs">
            <summary className="cursor-pointer font-medium">
              {acceptanceStatus(a.decision || a.status)} · {new Date(a.startedAt || a.decidedAt).toLocaleString()} ·{' '}
              {a.version.slice(0, 8)}
            </summary>
            {a.review && (
              <div className="my-2 wrap-anywhere whitespace-pre-wrap select-text">
                交叉审查 · {a.review.used} Token {a.review.problem}
                {a.review.rounds.map((round, n) => (
                  <div key={n} className="border-border mt-2 border-t pt-2">
                    第 {n + 1} 轮 · {round.version.slice(0, 8)}
                    {round.findings?.map((f, k) => (
                      <p key={k}>
                        {f.severity} · {f.file} L{f.line} · {f.detail}
                      </p>
                    ))}
                    <p>{round.tests}</p>
                    <p>{round.summary}</p>
                    <p>{round.repair}</p>
                  </div>
                ))}
              </div>
            )}
            {a.reason && <p className="mt-2 wrap-anywhere whitespace-pre-wrap select-text">{a.reason}</p>}
            {a.checks.map((check, k) => (
              <div className="mt-2 flex flex-col gap-1" key={k}>
                <code className="wrap-anywhere select-text">{check.command}</code>
                <p className={hint}>
                  退出码 {check.exitCode} · {check.durationMs} ms {check.error} {check.truncated && '· 输出已截断'}
                </p>
                <pre className="scrollbar-sleek max-h-44 overflow-auto whitespace-pre-wrap select-text">
                  {[check.stdout, check.stderr].filter(Boolean).join('\n')}
                </pre>
              </div>
            ))}
            {a.status === 'running' && <p className={hint}>正在执行 {a.commands[a.checks.length]}</p>}
          </details>
        ))}
      {!decided && (
        <section className="flex flex-col gap-2">
          <Label htmlFor="acceptance-reason">人工验收</Label>
          <Textarea
            id="acceptance-reason"
            placeholder="要求修改或拒绝时填写具体原因"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || !reason.trim() || r.status === 'stale'}
              onClick={() => decide('rejected')}
            >
              拒绝结果
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || !reason.trim() || r.status === 'stale'}
              onClick={() => decide('changes')}
            >
              要求修改
            </Button>
            <Button
              size="sm"
              className="ml-auto"
              disabled={disabled || w.status !== 'completed' || !['passed', 'pending'].includes(r.status)}
              onClick={() => decide('accepted')}
            >
              <Check data-icon="inline-start" />
              接受结果
            </Button>
          </div>
        </section>
      )}
      {op.error && (
        <p className="text-destructive text-xs" role="alert">
          {op.error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost-muted" size="xs" onClick={() => copy(false)}>
          <ClipboardCopy data-icon="inline-start" />
          复制交付报告
        </Button>
        <Button variant="ghost-muted" size="xs" onClick={() => copy(true)}>
          复制 PR 描述草稿
        </Button>
      </div>
    </div>
  );
}
function OriginalDelivery({ id, dispatch }: { id: string; dispatch: string }) {
  const [open, setOpen] = useState(false);
  const load = useCallback((signal: AbortSignal) => AcceptanceService.delivery.with({ signal })(id, dispatch), [id, dispatch]);
  const { value, error } = useScopedRead(open, load, 0);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)} className="flex flex-col gap-2 text-xs">
      <summary className="cursor-pointer">工作者结束时的交付快照</summary>
      {value ? <Changes record={{ ...value, existing: [] }} /> : <p className={hint}>{error || '正在读取快照…'}</p>}
    </details>
  );
}
function Changes({ record: r }: { record: AcceptanceDiff & { existing: string[] } }) {
  return (
    <section className="flex min-w-0 flex-col gap-2 text-xs">
      {!!r.existing.length && (
        <details>
          <summary className="text-muted-foreground cursor-pointer">开始前已有修改 · {r.existing.length} 个文件</summary>
          <pre className="scrollbar-sleek max-h-24 overflow-auto select-text">{r.existing.join('\n')}</pre>
        </details>
      )}
      {r.files.length ? (
        <details className="rounded-lg border p-2.5">
          <summary className="flex cursor-pointer items-center gap-2 font-medium">
            <FileDiff className="size-4" />
            查看变更 · {r.files.length} 个文件
          </summary>
          {r.files.map((f) => (
            <div className="mt-2 flex flex-wrap items-center gap-1.5" key={f.path}>
              <code className="min-w-0 flex-1 wrap-anywhere select-text">{f.path}</code>
              {f.existing && <Badge>已有修改</Badge>}
              <span>{f.binary ? '二进制' : '+' + f.added + ' / -' + f.removed}</span>
            </div>
          ))}
          <pre className="scrollbar-sleek bg-muted mt-2 max-h-80 overflow-auto rounded-md p-2 select-text">{r.patch}</pre>
          {r.truncated && <p>仅展示前 2 MiB</p>}
        </details>
      ) : (
        <p className={hint}>相对开始时的工作区没有文件变更。</p>
      )}
    </section>
  );
}
