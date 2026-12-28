import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { Check, ChevronDown, GitBranch, Info, Loader2, RefreshCw, X } from 'lucide-react';
import { useEffect, useState, useMemo } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Command, CommandInput, CommandItem, CommandList } from '@/chat/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { refLabel } from '@/chat/lib/git-review';
import { searchBaseBranches, branchChoices, sourceLineTotals } from '@/chat/lib/source-control';
import type { Branch, GitComparison, WorkspaceBoard } from '@/mygo';
import { useSavedBase } from '@/chat/lib/use-source-control-settings';

const number = (value: number) => value.toLocaleString('zh-CN');

export function BranchMenu({ close }: { close: () => void }) {
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const [query, setQuery] = useState('');
  const name = query.trim(),
    branch = workspace.detached ? '' : workspace.branch;
  const { choices, create } = branchChoices(workspace.branches, branch, name);
  const count = new Set(workspace.changes.map((entry) => entry.path)).size;
  const busy = shell.workspaceBusy || shell.workspaceDetailsBusy || shell.gitBusy;
  const blocker = shell.workspaceLocked
    ? '请等待智能体完成'
    : busy
      ? '切换前请先读取此工作树的更改'
      : count
        ? `切换分支前，请提交或放弃 ${count} 个已更改的文件`
        : '';
  function select(value: string, kind: 'local' | 'remote' | 'create') {
    if (busy || shell.workspaceLocked || (count && kind !== 'create')) return;
    close();
    void actions.switchBranch(value, kind);
  }
  return (
    <Command surface="inline" shouldFilter={false} label="切换分支">
      <CommandInput autoFocus value={query} onValueChange={setQuery} placeholder="搜索分支" aria-label="搜索分支" />
      {blocker && (
        <p role="status" className="bg-muted/50 text-muted-foreground flex items-start gap-2 border-b px-3 py-2 text-xs">
          <Info className="mt-px size-3.5 shrink-0" />
          {blocker}
        </p>
      )}
      <CommandList>
        {choices.map((row) => {
          const current = !row.remote && row.name === branch;
          const kind = row.remote ? 'remote' : 'local';
          return (
            <CommandItem
              key={kind + row.name}
              value={kind + ':' + row.name}
              disabled={current || !!blocker}
              data-current={current || undefined}
              onSelect={() => select(row.name, kind)}
            >
              <span className="min-w-0 flex-1 truncate">{row.name}</span>
              {current ? (
                <Check className="size-3" />
              ) : row.remote ? (
                <span className="text-muted-foreground text-xs">远程</span>
              ) : null}
            </CommandItem>
          );
        })}
        {create && (
          <CommandItem
            value={'new:' + name}
            disabled={busy || shell.workspaceLocked || workspace.changes.some((entry) => !!entry.conflict)}
            onSelect={() => select(name, 'create')}
          >
            <span className="truncate">
              从 {workspace.branch} 创建分支 {name}
            </span>
          </CommandItem>
        )}
      </CommandList>
    </Command>
  );
}

function BranchTotal({ comparison }: { comparison: GitComparison }) {
  const { shell } = useShell();
  const { added, removed, parts } = useMemo(
    () => sourceLineTotals(comparison, shell.workspace.changes),
    [comparison, shell.workspace.changes],
  );
  if (!added && !removed) return null;
  const breakdown = Object.entries(parts).map(
    ([label, count]) => `${label}新增 ${number(count.added)} 行，删除 ${number(count.removed)} 行`,
  );
  return (
    <span
      role="group"
      aria-label={`新增 ${number(added)} 行，删除 ${number(removed)} 行，${breakdown.join('，')}`}
      title={['代码构成', ...breakdown].join('\n')}
      data-testid="source-control-branch-line-total"
      className="inline-flex shrink-0 cursor-help items-center gap-1 whitespace-nowrap tabular-nums"
    >
      {added > 0 && (
        <span aria-hidden className="text-[color:var(--git-decoration-added)]">
          +{number(added)}
        </span>
      )}
      {removed > 0 && (
        <span aria-hidden className="text-[color:var(--git-decoration-deleted)]">
          -{number(removed)}
        </span>
      )}
    </span>
  );
}

export function SourceBranchHeader({
  comparison,
  error,
  retry,
  loading,
}: {
  comparison: GitComparison | null;
  error: string;
  retry: () => void;
  loading: boolean;
}) {
  const {
    shell: { workspace },
  } = useShell();
  const [open, setOpen] = useState(false);
  const base = refLabel(comparison?.base ?? '');
  return (
    <div
      className="text-muted-foreground flex min-w-0 shrink-0 items-center gap-2 px-2 py-1 text-[11px]"
      data-testid="source-control-branch-context"
    >
      <div className="flex min-h-7 min-w-0 flex-1 items-center">
        {workspace.detached ? (
          <span className="text-foreground min-w-0 flex-1 truncate font-mono" ref={titleOnOverflow(workspace.branch)}>
            {workspace.branch}
          </span>
        ) : (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="plain"
                type="button"
                aria-label={`切换分支：${workspace.branch}`}
                className="text-foreground focus-visible:ring-ring inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm px-1 py-1 font-mono text-xs font-medium outline-none hover:bg-(--work-hover) focus-visible:ring-1"
              >
                <GitBranch className="size-3 shrink-0" />
                <span className="min-w-0 truncate" ref={titleOnOverflow(workspace.branch)}>
                  {workspace.branch}
                </span>
                <ChevronDown className="size-3 shrink-0" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 p-0">
              <BranchMenu close={() => setOpen(false)} />
            </PopoverContent>
          </Popover>
        )}
      </div>
      {error ? (
        <div className="flex max-w-[45%] min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate" ref={titleOnOverflow(error)}>
            {error}
          </span>
          <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="重试" onClick={retry}>
            <RefreshCw />
          </Button>
        </div>
      ) : comparison ? (
        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap" data-testid="source-control-branch-status-line">
          {comparison.ahead > 0 && <span title={`领先 ${base} ${comparison.ahead} 次提交`}>↑{comparison.ahead}</span>}
          {comparison.behind > 0 && <span title={`落后 ${base} ${comparison.behind} 次提交`}>↓{comparison.behind}</span>}
          <BranchTotal comparison={comparison} />
        </div>
      ) : loading ? (
        <div className="flex shrink-0 items-center" aria-busy>
          <Loader2 className="size-3 animate-spin" />
        </div>
      ) : null}
    </div>
  );
}

export function BaseRefDialog({
  current,
  defaultBase,
  select,
  close,
}: {
  current: string;
  defaultBase: string;
  select: (ref: string) => void;
  close: () => void;
}) {
  const {
    shell: { workspace },
  } = useShell();
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/40" />
        <Dialog.Content className="bg-popover text-popover-foreground shadow-floating fixed top-1/2 left-1/2 z-[101] flex max-h-[min(85vh,36rem)] w-[calc(100%-2rem)] max-w-xl -translate-1/2 flex-col gap-4 overflow-hidden rounded-xl border p-4">
          <header className="shrink-0 space-y-1.5">
            <Dialog.Title className="text-sm font-semibold">更改基础引用</Dialog.Title>
            <Dialog.Description className="text-muted-foreground text-xs">选择此存储库的分支比较目标</Dialog.Description>
          </header>
          <div className="scrollbar-sleek -m-1 min-h-0 space-y-3 overflow-y-auto p-1">
            <BaseRefPicker current={current} defaultBase={defaultBase} branches={workspace.branches} select={select} />
          </div>
          <Dialog.Close className="text-muted-foreground hover:text-foreground absolute top-4 right-4" aria-label="关闭">
            <X className="size-4" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function BaseRefPicker({
  current,
  defaultBase,
  branches,
  select,
}: {
  current: string;
  defaultBase: string;
  branches: Branch[];
  select: (value: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [settled, setSettled] = useState('');
  const trimmed = query.trim();
  const searchable = trimmed.length >= 2 && new TextEncoder().encode(query).length <= 2048;
  const searching = searchable && trimmed !== settled;
  useEffect(() => {
    if (!searching) return;
    const timer = window.setTimeout(() => setSettled(trimmed), 200);
    return () => clearTimeout(timer);
  }, [searching, trimmed]);
  const matches = useMemo(
    () => (searchable && !searching ? searchBaseBranches(branches, trimmed) : []),
    [branches, trimmed, searchable, searching],
  );
  const effective = current || defaultBase;
  const label = refLabel(effective);
  const change = (next: string) => {
    setQuery('');
    setSettled('');
    select(next);
  };
  const multiple = new Set(branches.filter((branch) => branch.remote).map((branch) => branch.name.split('/')[0])).size > 1;
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-foreground truncate text-sm font-medium">{label || '没有默认的基础引用'}</div>
          <p className="text-muted-foreground text-xs">
            {current ? '固定此仓库' : label ? '跟随主分支 (' + label + ')' : '选择下面的一个基础分支'}
          </p>
          {multiple && (
            <p className="text-muted-foreground text-xs">
              已检测多个远程仓库，输入远程名称（例如 <code>upstream</code>）或完整的引用（例如 <code>upstream/main</code>
              ）来确定结果范围
            </p>
          )}
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!current} onClick={() => change('')}>
          跟随主分支
        </Button>
      </div>
      <Input
        surface="plain"
        className="border-input dark:bg-input/30 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full max-w-md rounded-md border bg-transparent px-2 text-[13px] outline-none focus-visible:ring-[3px]"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="按名称搜索分支..."
        placeholder="按名称搜索分支..."
      />
      {searching && <p className="text-muted-foreground text-xs">搜索分支...</p>}
      {!searching &&
        trimmed.length >= 2 &&
        (matches.length ? (
          <div className="border-border/50 scrollbar-sleek max-h-[min(12rem,40vh)] overflow-x-hidden overflow-y-auto rounded-md border p-1">
            {matches.map(({ ref, label }) => (
              <Button
                variant="plain"
                type="button"
                key={ref}
                aria-current={effective === ref ? 'true' : undefined}
                onClick={() => change(ref)}
                className="text-foreground hover:bg-muted/60 aria-current:bg-accent aria-current:text-accent-foreground flex w-full items-center justify-between rounded-sm px-3 py-2 text-left text-sm transition-colors"
              >
                <span className="truncate">{label}</span>
                {effective === ref && <span className="text-[10px] tracking-[0.18em] uppercase">当前</span>}
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">未找到匹配的分支</p>
        ))}
    </div>
  );
}

export function RepositoryBaseSetting({ board }: { board: WorkspaceBoard }) {
  const [{ base }, setBase] = useSavedBase(board.repositoryPath);
  return (
    <section className="space-y-3 py-3">
      <h3 className="text-sm font-semibold">默认工作树基础</h3>
      <BaseRefPicker
        current={base}
        defaultBase={board.defaultBase ?? ''}
        branches={board.branches}
        select={(next) => setBase({ base: next })}
      />
    </section>
  );
}
