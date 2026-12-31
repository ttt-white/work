import { useState } from 'react';
import {
  ArrowRightLeft,
  Check,
  Copy,
  GitBranch,
  GitFork,
  ListChecks,
  Network,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { planTasks, updateWorkerDraft, workerModeHelp, workerModes, type WorkerMode } from '@/chat/features/orchestration/lib/orchestration';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription, DialogClose } from '@/chat/ui/dialog';
import type { OrchestrationRequest } from '@/mygo';

type Example = { mode: WorkerMode; icon: LucideIcon; goal: string; tasks: string[]; dependencies?: number[][] };
type UseExample = (apply: (initial: OrchestrationRequest) => OrchestrationRequest) => void;
const examples: Example[] = [
  {
    mode: 'handoff',
    icon: ArrowRightLeft,
    goal: '接手当前聊天中未完成的工作，核对已有进度并列出下一步。',
    tasks: ['结合交接上下文核对相关文件，列出已完成的工作、待办和验收条件。'],
  },
  {
    mode: 'worktree-handoff',
    icon: GitBranch,
    goal: '到另一个已有工作树复核修复情况，保留当前分支。',
    tasks: ['在选定工作树核对修复涉及的文件及测试，报告还未解决的问题。'],
  },
  {
    mode: 'parallel',
    icon: GitFork,
    goal: '并行审查当前变更，分别检查接口兼容性和测试遗漏。',
    tasks: ['检查接口变更及调用方，列出不兼容的改动。', '检查现有测试，列出遗漏的边界条件和复现步骤。'],
  },
  {
    mode: 'sequence',
    icon: ListChecks,
    goal: '分阶段排查登录失败，先定位原因，再核对修复方案。',
    tasks: ['梳理登录流程和可能的失败路径，提供文件位置。', '根据上一步的证据评估修复方案，列出回归测试步骤。'],
  },
  {
    mode: 'worktrees',
    icon: Network,
    goal: '在独立工作树分别准备设置页重构和测试，分开审查。',
    tasks: ['梳理设置页状态，按已授权的范围重构组件并记录变更。', '梳理设置页的测试缺口，按已授权的范围补齐用例并记录结果。'],
  },
  {
    mode: 'graph',
    icon: Workflow,
    goal: '分别评估两种缓存方案，等两份结论齐全后比较取舍。',
    tasks: [
      '评估内存缓存的收益、限制和验证方法。',
      '评估磁盘缓存的收益、限制和验证方法。',
      '对照前两份报告，按响应速度、可靠性和维护成本比较方案。',
    ],
    dependencies: [[], [], [0, 1]],
  },
];

function ExampleDialog({ item, close, useExample }: { item: Example; close: () => void; useExample: UseExample | undefined }) {
  const [status, save] = useState<'initial' | 'copied' | 'error'>('initial');
  const Icon = item.icon,
    CopyIcon = status === 'copied' ? Check : Copy;
  const title = workerModes[item.mode];
  const prompt = '/orchestration ' + item.goal;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      save('copied');
    } catch {
      save('error');
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-[560px] gap-0 p-0">
        <DialogHeader className="gap-3 px-6 pt-6 pr-14">
          <div className="flex items-start gap-3">
            <div className="bg-(--work-field) text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-md">
              <Icon className="size-4" />
            </div>
            <div className="min-w-0 space-y-1.5">
              <DialogTitle className="text-base leading-snug font-semibold">{title}</DialogTitle>
              <DialogDescription className="text-muted-foreground text-xs leading-relaxed">
                {workerModeHelp[item.mode]}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="px-6 py-5">
          <div className="group border-(--work-divider) bg-editor-surface relative rounded-md border">
            <p className="px-3 py-3 pr-11 font-mono text-xs leading-relaxed select-text">{prompt}</p>
            <Button
              size="icon-xs"
              variant="ghost"
              className="absolute top-2 right-2 opacity-70 group-hover:opacity-100"
              aria-label={'复制' + title + '示例提示词'}
              onClick={() => void copy()}
            >
              <CopyIcon className="size-3.5" />
            </Button>
          </div>
          {status === 'error' && (
            <p className="text-destructive mt-2 text-xs" role="alert">
              复制失败，请选中文本手动复制。
            </p>
          )}
          {useExample && (
            <p className="text-muted-foreground mt-3 text-xs leading-relaxed">
              示例会填入可编辑的只读计划。请核对目标、工作区和权限，确认后才会启动。
            </p>
          )}
        </div>
        <DialogFooter className="border-(--work-divider) border-t px-4 py-3">
          {!useExample && (
            <DialogClose asChild>
              <Button variant="ghost" size="sm">
                完成
              </Button>
            </DialogClose>
          )}
          <Button size="sm" variant={useExample ? 'outline' : 'default'} onClick={() => void copy()}>
            <CopyIcon className="size-4" />
            {status === 'copied' ? '已复制' : '复制提示词'}
          </Button>
          {useExample && (
            <Button
              size="sm"
              onClick={() =>
                useExample((initial) =>
                  updateWorkerDraft(initial, {
                    goal: item.goal,
                    ...(item.mode === 'worktree-handoff' ? { workspacePath: '' } : {}),
                    ...planTasks(initial, { mode: item.mode, prompts: item.tasks, dependencies: item.dependencies ?? [] }),
                  }),
                )
              }
            >
              使用示例
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function OrchestrationExamples({ useExample }: { useExample?: UseExample }) {
  const [item, select] = useState<Example>();
  return (
    <section data-settings-group="" className="@container/examples space-y-3">
      <div className="space-y-1">
        <h3 className="text-[15px] leading-[1.4] font-semibold">如何选择编排方式</h3>
        <p className="text-muted-foreground text-xs leading-relaxed">
          开启自主协调后，协调者会根据进度调整分工、回答有依据的问题并汇总成果。新增项目、智能体或权限需你确认。选择一种方式查看示例。
        </p>
      </div>
      <div className="grid gap-2 @min-[520px]/examples:grid-cols-2">
        {examples.map((ex) => (
          <Button
            key={ex.mode}
            type="button"
            variant="outline"
            className="h-auto w-full items-start justify-start text-left whitespace-normal"
            onClick={() => select(ex)}
          >
            <div className="flex items-start gap-3">
              <div className="text-muted-foreground mt-0.5 flex size-6 shrink-0 items-center justify-center">
                <ex.icon className="size-4" />
              </div>
              <div className="min-w-0 space-y-1">
                <p className="work-section-title">{workerModes[ex.mode]}</p>
                <p className="text-muted-foreground text-xs leading-relaxed font-normal">{workerModeHelp[ex.mode]}</p>
              </div>
            </div>
          </Button>
        ))}
      </div>
      <div className="text-muted-foreground space-y-1.5 text-xs leading-relaxed">
        <h4 className="text-foreground flex items-center gap-1.5 text-sm font-medium">
          <SquareTerminal className="size-4" />
          通过命令行协调
        </h4>
        <p>
          确认计划后，协调者可直接用命令行派发就绪任务、答复提问、追加检查。工作者可回报进度和结果，省去你在多个终端之间转发消息。打开「运行记录」中的「命令行操作」可核对谁做了什么。
        </p>
        <p>
          若智能体未调用命令工具，Work 会按已确认的依赖和权限调度。在智能体终端运行{' '}
          <code className="wrap-anywhere select-text">work skills get orchestration --reference coordinator-loop</code>{' '}
          查看调用示例。
        </p>
        <p>仅支持本机的 Pi、Claude、Codex 和 Antigravity。请保持桌面应用运行。暂不支持跨主机协作或机器人派发。</p>
      </div>
      {item && <ExampleDialog item={item} close={() => select(undefined)} useExample={useExample} />}
    </section>
  );
}
