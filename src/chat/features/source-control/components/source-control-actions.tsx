import { FileCheck, FileX, Loader2, Minus, Plus, Trash, Undo2, X, type LucideIcon } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { useShell } from '@/chat/store';
import { conflictActions } from '@/chat/features/source-control/lib/source-control';
import type { FileChange, GitChangeAction } from '@/mygo';

export function SourceAction({
  title,
  icon: Icon,
  onClick,
  disabled = false,
}: {
  title: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      className="text-muted-foreground hover:bg-background/70 hover:text-foreground"
      size="icon-xs"
      variant="ghost"
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon className="size-3.5" />
    </Button>
  );
}

type Props = {
  disabled: boolean;
  confirm: (action: GitChangeAction) => void;
  stage: (entries: FileChange[], stage: boolean) => void;
};
export const overlay =
  'absolute right-0 top-0 bottom-0 flex shrink-0 items-center gap-1.5 bg-accent pr-3 pl-2 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto';
export function BatchActions({
  entries,
  disabled,
  confirm,
  stage,
  directory = false,
}: Props & { entries: FileChange[]; directory?: boolean }) {
  const { shell } = useShell();
  const staged = entries[0]?.staged;
  if (!entries.length) return null;
  return (
    <>
      {(!directory || !staged) && (
        <SourceAction
          title={directory ? '丢弃文件夹' : '全部丢弃'}
          icon={Undo2}
          onClick={() => confirm({ operation: 'discard', entries })}
          disabled={disabled || shell.workspaceLocked}
        />
      )}
      <SourceAction
        title={directory ? (staged ? '取消暂存文件夹' : '暂存文件夹') : staged ? '全部取消暂存' : '暂存全部'}
        icon={staged ? Minus : Plus}
        onClick={() => stage(entries, !staged)}
        disabled={disabled}
      />
    </>
  );
}
export function EntryActions({ entry, available, disabled, confirm, stage }: Props & { entry: FileChange; available: boolean }) {
  const { shell } = useShell();
  const conflict = entry.status === 'conflicted';
  return (
    <div className={overlay + (conflict ? ' pr-7 pl-1' : '')}>
      {conflict ? (
        conflictActions(entry, available).map(({ operation, label }) => (
          <SourceAction
            key={operation}
            title={label}
            icon={operation === 'keep-deletion' ? FileX : FileCheck}
            disabled={disabled || shell.workspaceLocked}
            onClick={() => confirm({ operation, entries: [entry] })}
          />
        ))
      ) : (
        <>
          {!entry.staged && (
            <SourceAction
              title={entry.status === 'untracked' ? '删除未跟踪的文件' : entry.status === 'deleted' ? '恢复文件' : '放弃更改'}
              icon={entry.status === 'untracked' ? Trash : Undo2}
              disabled={disabled || shell.workspaceLocked}
              onClick={() => confirm({ operation: 'discard', entries: [entry] })}
            />
          )}
          <SourceAction
            title={entry.staged ? '取消暂存' : '暂存'}
            icon={entry.staged ? Minus : Plus}
            disabled={disabled}
            onClick={() => stage([entry], !entry.staged)}
          />
        </>
      )}
    </div>
  );
}

export function SelectionBar({
  entries,
  clear,
  disabled,
  stage,
}: Omit<Props, 'confirm'> & { entries: FileChange[]; clear: () => void }) {
  const { shell } = useShell();
  const unstaged = entries.filter((entry) => !entry.staged && entry.status !== 'conflicted');
  const indexed = entries.filter((entry) => entry.staged);
  return (
    <div
      className="border-border bg-background flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2"
      aria-busy={shell.gitBusy}
    >
      <div className="flex min-w-0 grow items-center justify-between gap-2">
        <span className="min-w-0 text-xs font-medium wrap-anywhere tabular-nums">已选择 {entries.length} 项</span>
        {shell.gitBusy ? (
          <Loader2 className="text-muted-foreground size-3.5 animate-spin" />
        ) : (
          <Button type="button" variant="ghost-muted" size="icon-sm" className="size-7" aria-label="清除选择" onClick={clear}>
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      <div className="flex min-w-0 grow flex-wrap gap-1.5">
        {unstaged.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-auto min-h-7 min-w-0 flex-auto whitespace-normal"
            disabled={disabled}
            onClick={() => stage(unstaged, true)}
          >
            <Plus className="size-3" />
            暂存（{unstaged.length}）
          </Button>
        )}
        {indexed.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-auto min-h-7 min-w-0 flex-auto whitespace-normal"
            disabled={disabled}
            onClick={() => stage(indexed, false)}
          >
            <Minus className="size-3" />
            取消暂存（{indexed.length}）
          </Button>
        )}
      </div>
    </div>
  );
}
