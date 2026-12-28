import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { Check, ChevronDown, Cloud, GitBranch, GitBranchPlus, Info, Loader2, RefreshCw, X } from 'lucide-react';
import { useEffect, useState, useMemo } from 'react';
import * as Dialog from 'radix-ui/dialog';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { CommandGroup, CommandItem } from '@/chat/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { refLabel } from '@/chat/lib/git-review';
import { searchBaseBranches, branchChoices, countFiles, sourceLineTotals } from '@/chat/lib/source-control';
import type { Branch, GitComparison, WorkspaceBoard } from '@/mygo';
import { useSavedBase } from '@/chat/lib/use-source-control-settings';

import { WorkspaceMenu } from './workspace-menu';

const number = (value: number) => value.toLocaleString('zh-CN');

export function BranchMenu({ close }: { close: () => void }) {
  const { shell, actions } = useShell();
  const { workspace } = shell;
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<string | null>(null);
  const branch = workspace.detached ? '' : workspace.branch;
  const name = (draft ?? query).trim();
  const { choices, createIssue } = useMemo(
    () => branchChoices(workspace.branches, branch, name),
    [workspace.branches, branch, name],
  );
  const count = countFiles(workspace.changes);
  const blocker = shell.workspaceLocked
    ? '请等待智能体完成'
    : shell.workspaceBusy || shell.workspaceDetailsBusy || shell.gitBusy
      ? '正在读取工作区状态…'
      : workspace.changes.some((entry) => entry.conflict)
        ? '请先解决文件冲突'
        : '';
  const notice = blocker || (count ? `有 ${count} 个文件未提交，可保留更改新建分支。` : '');
  function select(value: string, kind: 'local' | 'remote' | 'create') {
    if (blocker || (kind === 'create' ? !value || createIssue : count)) return;
    close();
    void actions.switchBranch(value, kind);
  }
  if (draft !== null) {
    const error = name && createIssue;
    return (
      <form
        className="flex flex-col gap-3 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          select(name, 'create');
        }}
      >
        <div className="flex items-center gap-2 text-sm">
          <GitBranchPlus className="size-4 shrink-0" />
          <span className="shrink-0 font-medium">新建分支</span>
          <span className="text-muted-foreground ml-auto truncate text-xs" ref={titleOnOverflow(workspace.branch)}>
            基于 <bdi className="font-mono">{workspace.branch}</bdi>
          </span>
        </div>
        <Input
          autoFocus
          aria-label="新分支名称"
          aria-invalid={!!error}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          placeholder="新分支名称"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        {error ? (
          <p role="alert" className="text-destructive text-xs">
            {error}
          </p>
        ) : null}
        {blocker || count ? (
          <p role="status" className="text-muted-foreground text-xs">
            {blocker || '未提交的更改会保留在新分支上。'}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>
            取消
          </Button>
          <Button type="submit" size="sm" disabled={!!blocker || !name || !!error}>
            创建并切换
          </Button>
        </div>
      </form>
    );
  }
  const quickCreate = !!name && !createIssue;
  return (
    <WorkspaceMenu
      label="切换分支"
      listLabel="分支"
      query={query}
      onQueryChange={setQuery}
      placeholder="搜索分支"
      notice={
        notice && (
          <p
            role="status"
            className="bg-muted/50 text-muted-foreground flex shrink-0 items-start gap-2 border-b px-3 py-2 text-xs"
          >
            <Info className="mt-px size-3.5 shrink-0" />
            {notice}
          </p>
        )
      }
      footer={
        <CommandItem
          value="new-branch"
          disabled={!!blocker}
          onSelect={() => (quickCreate ? select(name, 'create') : setDraft(name))}
        >
          <GitBranchPlus />
          {quickCreate ? (
            <span className="truncate" ref={titleOnOverflow(name)}>
              创建并切换到 {name}
            </span>
          ) : (
            <span className="shrink-0">新建分支</span>
          )}
          <span className="text-muted-foreground ml-auto max-w-1/2 truncate text-xs" ref={titleOnOverflow(workspace.branch)}>
            基于 <bdi className="font-mono">{workspace.branch}</bdi>
          </span>
        </CommandItem>
      }
    >
      {[false, true].map((remote) => {
        const rows = choices.filter((row) => row.remote === remote);
        if (!rows.length) return null;
        const kind = remote ? 'remote' : 'local';
        const Icon = remote ? Cloud : GitBranch;
        return (
          <CommandGroup key={kind} heading={remote ? '远程分支' : '本地分支'}>
            {rows.map((row) => {
              const current = !remote && row.name === branch;
              return (
                <CommandItem
                  key={row.name}
                  value={kind + ':' + row.name}
                  disabled={current || !!notice}
                  data-current={current || undefined}
                  className="data-current:font-medium data-current:data-[disabled=true]:opacity-100"
                  onSelect={() => select(row.name, kind)}
                >
                  <Icon className="text-muted-foreground" />
                  <span dir="rtl" className="min-w-0 flex-1 truncate text-left" ref={titleOnOverflow(row.name)}>
                    <bdi dir="ltr">{row.name}</bdi>
                  </span>
                  {current && <Check aria-label="当前分支" />}
                </CommandItem>
              );
            })}
          </CommandGroup>
        );
      })}
      {!choices.length && !blocker && (
        <p className="text-muted-foreground px-3 py-5 text-center text-xs">{name ? '未找到匹配分支' : '暂无分支'}</p>
      )}
    </WorkspaceMenu>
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
                className="text-foreground inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm px-1 py-1 font-mono text-xs font-medium outline-none hover:bg-(--work-hover)"
              >
                <GitBranch className="size-3 shrink-0" />
                <span className="min-w-0 truncate" ref={titleOnOverflow(workspace.branch)}>
                  {workspace.branch}
                </span>
                <ChevronDown className="size-3 shrink-0" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              tone="panel"
              align="start"
              collisionPadding={8}
              className="w-[min(23rem,var(--radix-popover-content-available-width))]"
            >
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
        className="border-input dark:bg-input/30 placeholder:text-muted-foreground h-8 w-full max-w-md rounded-md border bg-transparent px-2 text-[13px] outline-none"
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
