import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { AutomationConfig, Manifest, PluginRef, PluginRequest } from '@/mygo';
import { AGENT_NAMES, AGENT_ORDER } from '../data';
import { scheduleLabel } from '../lib/automations';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Label } from '../ui/label';

const labels: Record<string, [string, string]> = {
  react: ['完全信任此插件的 React 界面？', '信任此版本并加载'],
  worker: ['完全信任并启动原生 Worker？', '信任此版本并启动'],
  command: ['运行插件命令？', '确认运行'],
  terminal: ['打开新终端并执行操作？', '确认执行'],
  action: ['执行工作台命令？', '确认运行'],
  showFile: ['在工作台打开文件？', '确认打开'],
  agentTerminal: ['在新终端启动智能体？', '确认启动'],
  agent: ['在新聊天中执行任务？', '确认发送并执行'],
  automation: ['确认自动化执行计划', '确认保存'],
  deleteAutomation: ['删除自动化？', '确认删除'],
  open: ['使用插件打开文件？', '确认打开'],
  create: ['从插件模板新建文件？', '确认新建'],
  save: ['将插件编辑的内容写入磁盘？', '确认保存'],
  'model.generate': ['允许插件调用 Work 模型？', '确认调用'],
  'worklog.generate': ['生成工作日志？', '生成总结'],
};
function agentLabel(id?: string) {
  const key = AGENT_ORDER.find((a) => a === id);
  return key ? AGENT_NAMES[key] : id;
}
function Preview({ text }: { text: string }) {
  return (
    <pre
      className="bg-muted scrollbar-sleek max-h-[36vh] overflow-auto rounded-lg p-3 font-sans text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap select-text"
      dir="auto"
    >
      {text}
    </pre>
  );
}
function AutomationReview({ config: c }: { config: AutomationConfig }) {
  return (
    <>
      <div className="space-y-1 text-sm wrap-anywhere">
        <p className="font-semibold">{c.name}</p>
        <p>
          {c.enabled ? '保存后启用' : '保存后暂停'} · {scheduleLabel(c.rule)} · {c.timezone}
        </p>
        <p>
          {c.projectPath} · {c.workspaceMode === 'existing' ? c.workspacePath : '新工作树 · ' + c.baseBranch}
        </p>
        <p>
          {agentLabel(c.agent)} · {c.model || '默认模型'} {c.effort} {c.fast && ' · 快速模式'} ·{' '}
          {c.surface === 'terminal' ? '终端' : '聊天'} · {c.reuseSession ? '复用会话' : '新会话'}
        </p>
        <p>
          {c.surface === 'terminal' || c.agent === 'antigravity' ? '使用智能体自身权限' : c.allowEdits ? '允许编辑文件' : '只读'}{' '}
          · 允许补跑 {c.missedRunGraceMinutes} 分钟
        </p>
        {c.extraAgentArgs && (
          <p>
            额外参数 <code>{c.extraAgentArgs}</code>
          </p>
        )}
        {c.precheck && (
          <>
            <p>运行前命令 · 超时 {c.precheckTimeoutSeconds} 秒</p>
            <Preview text={c.precheck} />
          </>
        )}
      </div>
      <Preview text={c.prompt} />
      <p className="text-muted-foreground text-xs">定时任务由 Work 独立运行。停用或卸载插件不会停止已保存的任务。</p>
    </>
  );
}
export type Review = { manifest: Manifest; scope: PluginRef; request: PluginRequest; finish: (ok: boolean) => void };
type ConfirmationProps = { review: Review; origin?: string };
export function Confirm(props: ConfirmationProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.review.finish(false);
      }}
    >
      <DialogContent
        className="plugin-security-chrome scrollbar-sleek max-h-[90dvh] max-w-xl gap-4 overflow-y-auto"
        data-plugin-review={props.review.request.operation.kind}
      >
        <ConfirmationDetails {...props} />
      </DialogContent>
    </Dialog>
  );
}
export function ConfirmationDetails({ review: { manifest: m, scope, request, finish }, origin }: ConfirmationProps) {
  const op = request.operation;
  const [ack, setAck] = useState(false);
  const [title, action] = labels[op.kind] ?? ['确认插件操作', '确认'];
  const item = m.items.find(
    (c) =>
      c.id === op.command &&
      c.kind === (op.kind === 'command' ? 'commands' : op.kind === 'create' ? 'newFiles' : 'customEditors'),
  );
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-6 text-base font-semibold">
          <ShieldCheck className="size-4" />
          {title}
        </DialogTitle>
        <DialogDescription className="text-muted-foreground text-xs wrap-anywhere">
          {m.name} · {m.key} · {m.version}
        </DialogDescription>
      </DialogHeader>
      {op.kind !== 'react' && op.kind !== 'model.generate' && !op.automation && !op.worklog && scope.project && (
        <p className="text-muted-foreground text-xs break-all select-text">
          {scope.project} {op.branch && ' · ' + op.branch}
        </p>
      )}
      {op.kind === 'model.generate' && (
        <>
          <p className="text-sm leading-6 wrap-anywhere">
            使用{' '}
            <strong>
              {agentLabel(op.agent)} · {op.model}
            </strong>{' '}
            处理下方内容。模型回复会实时返回此插件。
          </p>
          <p className="text-muted-foreground text-xs leading-5">
            请核对插件提供的全文。内容可能发往模型服务并消耗额度。Work 不附加当前项目或聊天记录。
          </p>
          <Preview text={op.prompt ?? ''} />
        </>
      )}
      {op.worklog && (
        <div className="flex flex-col gap-3 text-sm leading-6 wrap-anywhere">
          <p>
            使用{' '}
            <strong>
              {agentLabel(op.agent)} · {op.model}
            </strong>{' '}
            汇总 {op.worklog.date} 本机所有项目的 {op.worklog.count} 条工作记录。
          </p>
          <p className="text-muted-foreground">
            只发送任务标题、状态、需求和最终结果的必要摘录。手写补充、已有总结、执行过程、代码和终端输出不会发送。此次调用可能消耗模型额度。
          </p>
          {op.worklog.edited && <p>你已修改过总结。本次只生成新版预览，保留原文。</p>}
        </div>
      )}
      {op.kind === 'react' && (
        <>
          <p className="bg-status-warning/10 text-status-warning-text rounded-lg p-3 text-sm leading-relaxed">
            React 代码将在 Work 主窗口中运行，没有 iframe
            沙箱隔离。它可以读取或修改工作台数据、调用本机接口，甚至执行命令，权限不受插件清单限制。
          </p>
          <p className="text-muted-foreground text-xs break-all select-text">来源 · {origin}</p>
          <p className="text-muted-foreground text-xs break-all select-text">SHA-256 {m.hash}</p>
          <p className="text-sm leading-6">
            授权适用于本机所有项目中此版本的全部 React
            界面。可在插件详情的「权限」中撤销。撤销无法撤回已执行的操作。更新、回滚或停用后需要重新授权。
          </p>
          <Label className="flex items-center gap-2 text-sm font-normal">
            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} />
            我已核实来源并完全信任此版本的 React 代码
          </Label>
        </>
      )}
      {op.kind === 'worker' && (
        <>
          <p className="rounded-lg bg-amber-500/10 p-3 text-sm leading-relaxed text-amber-800 dark:text-amber-300">
            Worker 使用本机 Node.js 运行，拥有当前系统用户的完整权限。它可以直接读写文件和执行命令，这些操作不受 Work
            逐次确认限制。
          </p>
          <p className="text-muted-foreground text-xs break-all select-text">
            {m.main} · SHA-256 {m.hash}
          </p>
          <Label className="flex items-center gap-2 text-sm font-normal">
            <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} />
            我已核实来源并完全信任此版本的代码
          </Label>
        </>
      )}
      {op.kind === 'agent' && (
        <>
          <div className="space-y-1 text-sm wrap-anywhere">
            <p>
              {agentLabel(op.agent)} · {op.model} {op.effort} {op.fast && ' · 快速模式'}
            </p>
            {op.agent === 'pi' ? (
              <p className="font-medium text-amber-700 dark:text-amber-300">Pi 使用完全访问权限，可直接编辑文件和执行命令。</p>
            ) : (
              <p className="text-muted-foreground text-xs">权限模式为请求批准，由智能体在需要时请求授权。</p>
            )}
          </div>
          <Preview text={op.prompt ?? ''} />
        </>
      )}
      {op.automation && (
        <>
          {op.taskId && (
            <p className="text-xs wrap-anywhere">
              {op.kind === 'deleteAutomation' ? '删除' : '修改'}任务 · {op.taskId} · 版本 {op.revision}
            </p>
          )}
          <AutomationReview config={op.automation} />
        </>
      )}
      {op.kind === 'terminal' && <Preview text={op.command || '打开默认终端，不附加命令'} />}
      {op.kind === 'action' && <Preview text={op.command ?? ''} />}
      {op.kind === 'agentTerminal' && (
        <>
          <p className="text-sm">
            {agentLabel(op.agent)} · {op.model} {op.effort} {op.fast && ' · 快速模式'}
          </p>
          <p className="text-sm font-medium text-amber-700 dark:text-amber-300">
            使用本机命令行智能体自身的权限配置。
            {op.prompt ? '终端就绪后将尝试提交下方提示词，部分智能体需要手动发送。' : '仅启动智能体。'}
          </p>
          {op.prompt && <Preview text={op.prompt} />}
        </>
      )}
      {op.kind === 'command' && (
        <>
          <p className="text-sm">{item?.title}</p>
          <Preview text={m.key + '/' + op.command + ' → ' + (item?.action || '原生 Worker')} />
        </>
      )}
      {op.path && (
        <>
          <p className="text-sm break-all">
            {item?.title} · {op.path}
          </p>
          {op.kind === 'open' && (
            <p className="text-muted-foreground text-xs">
              {item?.frame === 'isolated' && '将通过独立窗口和临时会话打开。'}插件将收到这个文件的内容。 写入磁盘前需要再次确认。
            </p>
          )}
          {op.kind === 'save' &&
            (item?.contentKind === 'bytes' ? (
              <p className="text-xs">二进制文件 · {Math.floor(((op.data ?? '').replace(/=+$/, '').length * 3) / 4)} 字节</p>
            ) : (
              <Preview text={op.data ?? ''} />
            ))}
        </>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={() => finish(false)}>
          取消
        </Button>
        <Button disabled={(op.kind === 'worker' || op.kind === 'react') && !ack} onClick={() => finish(true)}>
          {action}
        </Button>
      </DialogFooter>
    </>
  );
}
