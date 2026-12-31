import { useCallback, useState } from 'react';
import { ArrowUp, ArrowDown, Trash2 } from 'lucide-react';
import { AppService, type GitGraphStep, type WorkspaceCommit } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Textarea } from '@/chat/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/chat/ui/select';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';

export function GraphSteps({
  root,
  base,
  head,
  items,
  edit,
  preview,
  disabled,
}: {
  root: string;
  base: string;
  head: string;
  items: WorkspaceCommit[];
  edit: boolean;
  preview: (steps: GitGraphStep[]) => void;
  disabled: boolean;
}) {
  const load = useCallback(
    (signal: AbortSignal) => AppService.gitRebaseRange.with({ signal })(root, head, base),
    [root, head, base],
  );
  const range = useGitRead(edit && !!base, load, base);
  const [draft, change] = useState<GitGraphStep[]>();
  const steps = draft ?? range.value ?? [];
  function patch(index: number, value: Partial<GitGraphStep>) {
    change(steps.map((step, i) => (i === index ? { ...step, ...value } : step)));
  }
  function move(index: number, delta: number) {
    const next = steps.slice();
    const target = index + delta;
    if (!next[target]) return;
    next.splice(target, 0, ...next.splice(index, 1));
    change(next);
  }
  return (
    <>
      {edit ? (
        <p className="text-muted-foreground leading-5">
          从所选基础提交之后到当前 HEAD，最多 50
          条线性提交。可以调整顺序、改写信息或合入上一条。已发布的历史改写后需要单独处理同步。
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">从当前图谱范围勾选最多 50 条。下方顺序即实际拣选顺序。</p>
          <div className="scrollbar-sleek max-h-44 overflow-auto rounded-md border p-1">
            {items
              .filter((item) => item.parents.length < 2)
              .map((item) => {
                const checked = steps.some((step) => step.hash === item.hash);
                return (
                  <label className="hover:bg-accent flex min-w-0 items-center gap-2 rounded px-2 py-1.5" key={item.hash}>
                    <Checkbox
                      checked={checked}
                      disabled={!checked && steps.length >= 50}
                      onCheckedChange={(v) =>
                        change(
                          v
                            ? [...steps, { action: 'pick', hash: item.hash, message: item.subject }]
                            : steps.filter((s) => s.hash !== item.hash),
                        )
                      }
                    />
                    <code>{item.hash.slice(0, 8)}</code>
                    <span className="truncate">{item.subject}</span>
                  </label>
                );
              })}
          </div>
        </>
      )}
      {range.error && (
        <p className="text-destructive" role="alert">
          {range.error}
        </p>
      )}
      {range.loading && <p role="status">正在读取提交范围…</p>}
      {!!steps.length && (
        <div className="scrollbar-sleek flex max-h-64 flex-col gap-1 overflow-y-auto">
          {steps.map((step, index) => (
            <div key={step.hash} className="flex shrink-0 flex-col gap-1 rounded-md border p-1.5">
              <div className="flex min-w-0 items-center gap-1">
                <span className="text-muted-foreground w-5 text-center">{index + 1}</span>
                {edit && (
                  <Select value={step.action} onValueChange={(action) => patch(index, { action })}>
                    <SelectTrigger size="xs" aria-label={'步骤 ' + (index + 1)}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pick">保留</SelectItem>
                      <SelectItem value="reword">改写信息</SelectItem>
                      <SelectItem value="squash" disabled={!index}>
                        合入上一条
                      </SelectItem>
                    </SelectContent>
                  </Select>
                )}
                <code>{step.hash.slice(0, 8)}</code>
                <span className="min-w-0 flex-1 truncate" title={step.message}>
                  {step.message.split('\n')[0]}
                </span>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  tooltip
                  aria-label="上移提交"
                  disabled={!index}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  tooltip
                  aria-label="下移提交"
                  disabled={index === steps.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown />
                </Button>
                {!edit && (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    tooltip
                    aria-label="移出拣选列表"
                    onClick={() => change(steps.filter((_, i) => i !== index))}
                  >
                    <Trash2 />
                  </Button>
                )}
              </div>
              {step.action === 'reword' && (
                <Textarea
                  className="text-xs md:text-xs"
                  aria-label={'新的提交信息 ' + (index + 1)}
                  value={step.message}
                  onChange={(event) => patch(index, { message: event.target.value })}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {steps[0]?.action === 'squash' && (
        <p role="alert" className="text-destructive">
          第一条提交不能合入上一条
        </p>
      )}
      <Button
        size="toolbar"
        className="self-end"
        disabled={
          disabled ||
          !steps.length ||
          steps[0]?.action === 'squash' ||
          steps.some((step) => step.action === 'reword' && !step.message.trim())
        }
        onClick={() => preview(steps)}
      >
        预览{edit ? '变基' : '拣选'}顺序
      </Button>
    </>
  );
}
