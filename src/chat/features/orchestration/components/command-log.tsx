import { ChevronDown, SquareTerminal } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/chat/ui/collapsible';
import type { OrchestrationRun } from '@/mygo';
import { AgentLabel, hint } from '../../automations/components/shared';

const labels: Record<string, string> = {
  'run-create': '创建运行',
  'run-use': '切换运行',
  'task-create': '增加任务',
  'task-update': '调整任务',
  'task-update --note': '更新进度',
  'worker-start': '提交派发',
  'worker-stop': '请求停止',
  'worker-release': '请求释放',
  'worker-retain': '保留工作者',
  'worker-keep-open': '保持打开',
  'worker-abandon': '放弃派发',
  dispatch: '派发到终端',
  'gate-create': '请求决定',
  'gate-resolve': '提交决定',
  send: '发送消息',
  'send --type worker_done': '提交结果',
  ask: '提问',
  reply: '答复问题',
  approve: '批准请求',
  deny: '拒绝请求',
};
const roles: Record<string, string> = { coordinator: '协调者', worker: '工作者', terminal: '智能体终端', local: '本机命令行' };

export function CommandLog({ run }: { run: OrchestrationRun }) {
  const entries = run.commandLog;
  if (!entries?.length) return null;
  return (
    <Collapsible className="bg-(--work-field) rounded-lg" data-command-log="">
      <CollapsibleTrigger variant="summary" className="px-3 py-3">
        <span className="flex items-center gap-2 text-sm font-medium">
          <ChevronDown className="size-3.5 transition-transform group-data-[state=closed]:-rotate-90" />
          <SquareTerminal className="size-4" />
          命令行操作
        </span>
        <span className="text-muted-foreground text-xs">
          {entries.length === 100 ? '最近 ' : ''}
          {entries.length} 条
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3 pb-2">
        <p className={hint + ' py-2'}>这里只显示已提交的操作。查询和重复回执不计入，实际执行结果见任务状态。</p>
        <ol className="scrollbar-sleek divide-border/60 max-h-72 divide-y overflow-auto text-xs select-text">
          {entries.map((entry, i) => {
            const index = run.tasks?.findIndex((t) => t.id === entry.taskId) ?? -1;
            const agent =
              entry.role === 'coordinator'
                ? run.config.coordinator.agent
                : entry.role === 'worker' && index >= 0
                  ? run.config.tasks[index]?.agent
                  : undefined;
            return (
              <li key={entry.at + '-' + i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <time className="text-muted-foreground tabular-nums">
                  {new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })}
                </time>
                <span className="flex items-center gap-1.5">
                  {agent && <AgentLabel value={agent} />}
                  {roles[entry.role] ?? '命令行'}
                </span>
                <span>
                  {labels[entry.name] ?? '提交操作'}
                  {index >= 0 ? ' · #' + (index + 1) : ''}
                </span>
                {entry.blocked && <span className="text-amber-700 dark:text-amber-400">提交时待确认</span>}
                <code className="text-muted-foreground ml-auto wrap-anywhere">{entry.name}</code>
              </li>
            );
          })}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
