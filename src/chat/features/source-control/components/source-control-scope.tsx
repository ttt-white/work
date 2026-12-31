import { actionPopoverAnchor, type ActionPopoverAnchor } from '@/chat/shared/lib/action-popover';
import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { setParent } from '@/chat/features/sidebar/lib/sidebar-worktrees';
import { NotesMenuItem } from './source-control-notes';
import { GitHubBarMenuItem } from '../../github/components/github-pulls';
import { useContext, useCallback, useRef, useState, type KeyboardEvent } from 'react';
import {
  ChevronDown,
  ChevronsUpDown,
  Ellipsis,
  GitGraph,
  List,
  ListTree,
  RefreshCw,
  Search,
  Settings2,
  Unlink,
  X,
} from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type WorkspaceCommit } from '@/mygo';
import { useShell } from '@/chat/store';
import { refLabel } from '@/chat/features/source-control/lib/git-review';
import { commitMatches, countFiles, type ChangeScope } from '@/chat/features/source-control/lib/source-control';
import { formatCompactTime } from '@/chat/features/sidebar/lib/sidebar-projects';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/chat/ui/dropdown-menu';
import { BaseRefDialog } from './source-control-branch';
import { WorktreeCatalogContext } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { useSavedBase, useComparePolicy } from '@/chat/features/source-control/lib/use-source-control-settings';

import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
function treeSetting(value: unknown) {
  return { tree: value === true || (!!value && typeof value === 'object' && 'tree' in value && value.tree === true) };
}

export function useChangeList(scope: ChangeScope, enabled: boolean, repository: string) {
  const {
    shell: { workspace, workspaceDetailsBusy },
    actions,
  } = useShell();
  const { path } = workspace;
  const catalog = useContext(WorktreeCatalogContext);
  const worktree = catalog?.byPath.get(path);
  const pinned = worktree && catalog?.details[worktree.id]?.baseRef;
  const [{ base: legacy }, setLegacy] = useSavedBase(path);
  const [{ base: repoBase }, setRepoBase] = useSavedBase(repository);
  const [{ compareUpstream }] = useComparePolicy();
  const base = pinned || legacy || repoBase;
  const [{ tree }, setTree] = useSidebarPreferences('work-changes-tree', treeSetting);
  const [revision, bump] = useState(0);
  const hash = typeof scope === 'object' ? scope.hash : '';
  const readComparison = useCallback(
    (signal: AbortSignal) => AppService.sourceControlComparison.with({ signal })(path, base, compareUpstream),
    [path, base, compareUpstream],
  );
  const request = useGitRead(
    enabled && !workspaceDetailsBusy && isMyGo(),
    readComparison,
    workspace,
    JSON.stringify([path, workspace.branch, base, compareUpstream, revision]),
  );
  const comparison = request.value ?? null;
  const readFiles = useCallback((signal: AbortSignal) => AppService.commitFiles.with({ signal })(path, hash), [hash, path]);
  const files = useGitRead(!!hash && enabled && isMyGo(), readFiles, revision);
  const retry = useCallback(() => {
    bump((value) => value + 1);
  }, []);
  const refresh = () => {
    retry();
    void actions.refreshWorkspace();
  };
  const all = [...workspace.changes, ...(comparison?.entries ?? [])];
  const allCount = countFiles(all),
    uncommitted = countFiles(workspace.changes);
  const currentCount = scope === 'all' ? allCount : scope === 'uncommitted' ? uncommitted : files.value?.length;
  return {
    repository,
    comparison,
    base,
    tree,
    allCount,
    uncommitted,
    currentCount,
    unlinkParent:
      worktree && catalog?.details[worktree.id]?.parent
        ? () => catalog.updateDetails((current) => setParent(current, [worktree.id]))
        : undefined,
    error: request.error ?? '',
    refresh,
    retry,
    toggleTree: () => setTree({ tree: !tree }),
    changeBase: (next: string) => {
      if (pinned) {
        catalog.updateDetails((prev) => {
          const detail = { ...prev[worktree.id] };
          if (next) detail.baseRef = next;
          else delete detail.baseRef;
          return { ...prev, [worktree.id]: detail };
        });
      } else if (path !== repository && legacy) setLegacy({ base: next });
      else setRepoBase({ base: next });
      retry();
    },
    historyBase: comparison?.branchHistory ? comparison.base : '',
    loading: files.loading,
    filesError: files.error,
    entries: hash ? (files.value ?? []) : scope === 'all' ? (comparison?.entries ?? []) : [],
  };
}

type ChangeList = ReturnType<typeof useChangeList>;
type ScopeProps = {
  model: ChangeList;
  scope: ChangeScope;
  setScope: (next: ChangeScope) => void;
  query: string;
  setQuery: (value: string) => void;
};

const meta = (row: WorkspaceCommit) =>
  [row.hash.slice(0, 7), row.author, formatCompactTime(row.time * 1000)].filter(Boolean).join(' · ');
function ScopeText({ title, detail }: { title: string; detail: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="truncate">{title}</span>
      {detail && <span className="text-muted-foreground truncate text-[11px]">{detail}</span>}
    </span>
  );
}

function CommitOptions({
  model,
  scope,
  setScope,
  changeBase,
  openGraph,
}: Pick<ScopeProps, 'model' | 'scope' | 'setScope'> & { changeBase: () => void; openGraph: () => void }) {
  const {
    shell: { workspace },
  } = useShell();
  const [query, setQuery] = useState('');
  const [attempt, retry] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const { historyBase, comparison, allCount, uncommitted } = model;
  const base = refLabel(comparison?.base || model.base);
  const ahead = comparison?.ahead ?? 0;
  const readHistory = useCallback(
    (signal: AbortSignal) => AppService.sourceControlHistory.with({ signal })(workspace.path, historyBase),
    [workspace.path, historyBase],
  );
  const { value, error } = useGitRead(isMyGo(), readHistory, JSON.stringify([comparison?.head, attempt]));
  const rows = isMyGo() ? value : [];
  const filtered = rows?.filter((row) => commitMatches(row, query)) ?? [];
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    const field = input.current;
    if (!field || !['ArrowUp', 'ArrowDown'].includes(event.key) || event.nativeEvent.isComposing) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitemradio],[role=menuitem],input'),
    ).filter((item) => !item.hasAttribute('data-disabled'));
    const index = items.indexOf(event.target as HTMLElement);
    if (index < 0) return;
    const next = items[index + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next && (next === field || event.target === field)) {
      event.preventDefault();
      event.stopPropagation();
      next.focus();
    }
  };
  return (
    <DropdownMenuContent
      align="start"
      className="w-[min(340px,calc(100vw-16px))] [&_[role=menuitemradio]]:text-xs"
      onKeyDownCapture={navigate}
    >
      {base && (
        <>
          <DropdownMenuItem onSelect={changeBase}>
            <span className="min-w-0 flex-1 truncate">与 {base} 比较</span>
            <ChevronsUpDown className="text-muted-foreground size-3" />
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuRadioGroup
        value={typeof scope === 'string' ? scope : scope.hash}
        onValueChange={(value) => {
          const pick = value === 'all' || value === 'uncommitted' ? value : rows?.find((row) => row.hash === value);
          if (pick) setScope(pick);
        }}
      >
        <DropdownMenuRadioItem value="all" className="items-start">
          <ScopeText title="所有更改" detail={`${allCount} 个文件` + (ahead > 0 ? ` · ${ahead} 次提交` : '')} />
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="uncommitted" className="items-start">
          <ScopeText title="未提交" detail={uncommitted ? `${uncommitted} 个文件` : '无'} />
        </DropdownMenuRadioItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{historyBase ? '此分支上的提交' : '最近提交'}</DropdownMenuLabel>
        {((rows?.length ?? 0) > 10 || query) && (
          <div className="px-1.5 pb-1">
            <Input
              surface="plain"
              ref={input}
              type="text"
              aria-label="筛选提交"
              placeholder="筛选提交"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation();
              }}
              className="border-input placeholder:text-muted-foreground focus-visible:border-ring h-6 w-full rounded-md border bg-transparent px-2 text-xs outline-none"
            />
          </div>
        )}
        {filtered.map((row) => (
          <DropdownMenuRadioItem key={row.hash} value={row.hash} className="items-start">
            <ScopeText title={row.subject} detail={meta(row)} />
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {error ? (
        <div className="text-muted-foreground flex items-center gap-2 px-2.5 py-1 text-xs">
          <span title={error} className="mr-auto truncate">
            无法加载提交
          </span>
          <DropdownMenuItem
            onSelect={(e) => {
              e.preventDefault();
              retry((n) => n + 1);
            }}
          >
            重试
          </DropdownMenuItem>
        </div>
      ) : (
        !filtered.length && (
          <div className="text-muted-foreground px-2.5 py-1 text-xs">
            {!rows ? '正在加载提交…' : query.trim() ? '没有匹配的提交' : historyBase ? '此分支上还没有提交' : '还没有提交'}
          </div>
        )
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={openGraph}>
        <GitGraph className="size-3.5" />在 Git Graph 中查看更早的历史
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}

export function ScopeBar({ model, scope, setScope, query, setQuery }: ScopeProps) {
  const { shell, actions } = useShell();
  const [open, setOpen] = useState(false);
  const [baseDialog, setBaseDialog] = useState<ActionPopoverAnchor | null>(null);
  const [filtering, setFiltering] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null),
    scopeButton = useRef<HTMLButtonElement>(null);
  const title = scope === 'all' ? '所有更改' : scope === 'uncommitted' ? '未提交' : scope.subject;
  const filterLabel = query.trim() ? `筛选器：${query}` : '按文件名筛选';
  const treeLabel = model.tree ? '以列表查看' : '以树形查看';
  const closeFilter = () => {
    setFiltering(false);
    requestAnimationFrame(() => filterButton.current?.focus());
  };
  const openGraph = () => actions.openGitView({ kind: 'graph' });
  const changeBase = () => setBaseDialog(actionPopoverAnchor(scopeButton.current));
  return (
    <div className="bg-sidebar sticky -top-1 z-10 shrink-0" data-file-list-header="">
      <div className="@container/change-scope flex h-8 items-center px-2" data-testid="source-control-change-scope">
        {filtering ? (
          <div className="work-search flex-1 gap-1 pr-1">
            <Search className="text-muted-foreground size-3 shrink-0 opacity-80" />
            <Input
              surface="plain"
              autoFocus
              type="text"
              className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none"
              aria-label="搜索文件..."
              placeholder="搜索文件..."
              value={query}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  closeFilter();
                }
              }}
            />
            <Button
              size="icon-xs"
              type="button"
              variant="ghost-muted"
              className="-mr-1 size-5"
              aria-label="清除并关闭筛选器"
              onClick={() => {
                setQuery('');
                closeFilter();
              }}
            >
              <X className="size-3" />
            </Button>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            <DropdownMenu open={open} onOpenChange={setOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="plain"
                  ref={scopeButton}
                  type="button"
                  title={typeof scope === 'object' ? title + '\n' + meta(scope) : undefined}
                  className="text-foreground hover:bg-accent focus-visible:ring-ring/50 -ml-0.5 inline-flex h-6 min-w-0 shrink items-center rounded-md px-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px]"
                  data-testid="source-control-change-scope-trigger"
                >
                  <span className="min-w-0 truncate" ref={titleOnOverflow(typeof scope === 'string' ? title : undefined)}>
                    {title}
                  </span>
                  <ChevronDown className="text-muted-foreground size-3 shrink-0" />
                </Button>
              </DropdownMenuTrigger>
              {open && (
                <CommitOptions model={model} scope={scope} setScope={setScope} changeBase={changeBase} openGraph={openGraph} />
              )}
            </DropdownMenu>
            {scope !== 'all' && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="-ml-1 size-5 @max-[200px]/change-scope:hidden"
                aria-label="显示所有更改"
                onClick={() => {
                  scopeButton.current?.focus();
                  setScope('all');
                }}
              >
                <X className="size-3" />
              </Button>
            )}
            {model.currentCount !== undefined && (
              <span
                data-testid="source-control-change-scope-count"
                className="text-muted-foreground ml-0.5 shrink-0 text-[11px] tabular-nums"
              >
                {model.currentCount.toLocaleString('zh-CN')}
              </span>
            )}
            <div className="ml-auto flex shrink-0 items-center">
              <Button
                ref={filterButton}
                type="button"
                size="icon-xs"
                variant={query.trim() ? 'secondary' : 'ghost-muted'}
                className="relative size-5 rounded-sm"
                aria-label={filterLabel}
                onClick={() => setFiltering(true)}
              >
                <Search className="size-3.5" />
                {!!query.trim() && <span className="bg-foreground absolute right-0.5 bottom-0.5 size-1 rounded-full" />}
              </Button>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                className="size-5 rounded-sm"
                aria-label={treeLabel}
                onClick={model.toggleTree}
              >
                {model.tree ? <List className="size-3.5" /> : <ListTree className="size-3.5" />}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    className="size-5 rounded-sm"
                    aria-label="更多源代码管理操作"
                  >
                    <Ellipsis className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[180px]">
                  <DropdownMenuItem onSelect={openGraph}>
                    <GitGraph className="size-3.5" />
                    图谱
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={changeBase}>
                    <Settings2 className="size-3.5" />
                    更改基础引用…
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={shell.workspaceBusy || shell.workspaceDetailsBusy || shell.gitBusy}
                    onSelect={model.refresh}
                  >
                    <RefreshCw className="size-3.5" />
                    刷新分支比较
                  </DropdownMenuItem>
                  <NotesMenuItem />
                  <GitHubBarMenuItem path={model.repository} />
                  {model.unlinkParent && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={model.unlinkParent}>
                        <Unlink className="size-3.5" />
                        从父级中删除
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}
      </div>
      {baseDialog && (
        <BaseRefDialog
          anchor={baseDialog}
          current={model.base}
          defaultBase={model.comparison?.defaultBase ?? ''}
          select={(ref) => {
            model.changeBase(ref);
            setBaseDialog(null);
          }}
          close={() => setBaseDialog(null)}
        />
      )}
    </div>
  );
}
