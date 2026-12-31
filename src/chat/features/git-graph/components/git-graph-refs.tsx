import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { BranchDeletion, branchProtection, type BranchDeletionProps } from './git-graph-delete';
import { ArrowUpRight, ChevronDown, GitBranch, LocateFixed, Star, Tag, Trash2 } from 'lucide-react';
import { AppService, type GitHistoryRef } from '@/mygo';
import { useGitRead } from '@/chat/features/source-control/lib/use-git-read';
import { Badge } from '@/chat/ui/badge';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { graphBadges, type GraphFilter } from '@/chat/features/git-graph/lib/git-graph';
import type { BoardCard } from '@/chat/features/workspace/lib/workspace-board';
import { cn } from '@/lib/class-names';
import { copyTextToClipboard, type ContextMenuState } from '../../../shared/components/context-menu';

function favoriteRefs(raw: unknown) {
  return {
    refs:
      raw && typeof raw === 'object' && 'refs' in raw && Array.isArray(raw.refs)
        ? raw.refs.filter((id): id is string => typeof id === 'string')
        : ([] as string[]),
  };
}
// Keep the distinguishing end of long generated branch names visible.
function RefName({ name, id }: { name: string; id: string }) {
  const slash = name.indexOf('/');
  const split = slash >= 0 && slash < 10 ? slash + 1 : 0;
  const prefix = split ? name.slice(0, split) : '';
  return (
    <span className="flex min-w-0 flex-1 items-center whitespace-nowrap" title={id}>
      {split > 0 && <span className="shrink-0">{prefix}</span>}
      <span className="min-w-0 truncate" dir="rtl">
        <bdi dir="auto">{name.slice(split)}</bdi>
      </span>
    </span>
  );
}

export function GraphJump({
  path,
  head,
  locate,
  hideRemotes,
}: {
  path: string;
  head: string;
  locate: (hash: string) => void;
  hideRemotes: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, search] = useState('');
  const result = useGitRead(
    open,
    useCallback((signal: AbortSignal) => AppService.gitHistoryRefs.with({ signal })(path, ''), [path]),
    open,
  );
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    const refs = head ? [{ id: 'HEAD', name: 'HEAD', revision: head }, ...(result.value ?? [])] : (result.value ?? []);
    return refs
      .filter(
        (ref) =>
          (!hideRemotes || !ref.id.startsWith('refs/remotes/')) &&
          (ref.id.toLowerCase().includes(term) || ref.revision.startsWith(term)),
      )
      .slice(0, 80);
  }, [query, result.value, head, hideRemotes]);
  function jump(hash: string) {
    setOpen(false);
    locate(hash);
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        search('');
      }}
    >
      <PopoverTrigger asChild>
        <Button size="toolbar" variant="ghost">
          跳转到
          <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="跳转到分支、标签或提交" align="end" className="flex w-72 flex-col gap-1 p-2">
        <Input
          density="compact"
          aria-label="跳转到分支、标签或提交"
          placeholder="分支、标签或完整提交哈希"
          value={query}
          onChange={(event) => search(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(query.trim())) jump(query.trim().toLowerCase());
            else if (matches[0]) jump(matches[0].revision);
          }}
        />
        <div className="scrollbar-sleek max-h-72 overflow-auto">
          {result.error && (
            <p role="alert" className="text-destructive text-xs">
              {result.error}
            </p>
          )}
          {matches.map((ref) => (
            <Button
              key={ref.id}
              variant="ghost"
              size="xs"
              className="w-full justify-start gap-1.5 text-left"
              onClick={() => jump(ref.revision)}
            >
              {ref.id.startsWith('refs/tags/') ? <Tag /> : <GitBranch />}
              <RefName name={ref.name} id={ref.id} />
              <code className="text-muted-foreground text-[11px]">{ref.revision.slice(0, 8)}</code>
            </Button>
          ))}
          {!matches.length && !result.loading && !result.error && (
            <p className="text-muted-foreground px-2 py-1 text-xs">没有匹配的引用，可输入完整哈希并回车</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function GitGraphFilter({
  legacy,
  head,
  current,
  workspaces,
  disabled,
  refresh,
  batch,
  remoteDelete,
  allowForce,
  locate,
  path,
  filter,
  change,
}: BranchDeletionProps & {
  batch: boolean;
  remoteDelete: boolean;
  legacy: boolean;
  locate: (hash: string) => void;
  filter: GraphFilter;
  change: (next: GraphFilter) => void;
}) {
  const [deleting, setDeleting] = useState<{ ref: GitHistoryRef | null; remote: boolean }>();
  const [draft, setDraft] = useState<GraphFilter>();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; refs?: GitHistoryRef[]; error?: string }>();
  const open = draft !== undefined;
  const [favorites, saveFavorites] = useSidebarPreferences('work.git-graph.favorites:' + path, favoriteRefs);
  const excluded = draft !== undefined && typeof draft === 'object' && !Array.isArray(draft);
  const chosen = new Set(Array.isArray(draft) ? draft : excluded ? draft.exclude : []);
  const matches = result?.query === query ? result : undefined;
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void AppService.gitHistoryRefs
        .with({ signal: ctrl.signal })(path, query)
        .then(
          (refs) => {
            if (!ctrl.signal.aborted) setResult({ query, refs });
          },
          (e: unknown) => {
            if (!ctrl.signal.aborted) setResult({ query, error: e instanceof Error ? e.message : String(e) });
          },
        );
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [path, open, query]);
  function close(next?: GraphFilter) {
    setDraft(undefined);
    setResult(undefined);
    if (next !== undefined)
      change(typeof next === 'object' && !(Array.isArray(next) ? next : next.exclude).length ? 'all' : next);
  }
  function remove(ref: GitHistoryRef | null, remote = !!ref?.id.startsWith('refs/remotes/')) {
    close();
    setDeleting({ ref, remote });
  }
  function deleted(ids: Set<string>) {
    saveFavorites(({ refs }) => ({ refs: refs.filter((id) => !ids.has(id)) }));
    const selected = Array.isArray(filter) ? filter : typeof filter === 'object' ? filter.exclude : [];
    const remaining = selected.filter((id) => !ids.has(id));
    if (remaining.length === selected.length) refresh();
    else change(!remaining.length ? 'all' : Array.isArray(filter) ? remaining : { exclude: remaining });
    setQuery('');
  }
  return (
    <>
      <Popover open={open} onOpenChange={(next) => (next ? setDraft(filter) : close(draft))}>
        <PopoverTrigger asChild>
          <Button size="toolbar" variant="ghost" className="text-foreground" data-git-filter="">
            {filter === 'head' ? '当前分支' : filter === 'all' ? '所有分支' : !Array.isArray(filter) ? '排除分支' : '选定分支'}
            <ChevronDown />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          aria-label="筛选分支和标签"
          align="start"
          collisionPadding={8}
          className="bg-popover flex max-h-[var(--radix-popover-content-available-height)] w-[28rem] max-w-[calc(100vw-1rem)] flex-col gap-2 overflow-y-auto p-3"
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            close();
          }}
        >
          <div className="flex shrink-0 flex-wrap gap-1">
            <Button size="sm" variant="ghost" onClick={() => close('all')}>
              所有分支
            </Button>
            <Button size="sm" variant="ghost" onClick={() => close('head')}>
              当前分支
            </Button>
            {!legacy && (
              <Button
                size="sm"
                variant={excluded ? 'secondary' : 'ghost'}
                aria-pressed={excluded}
                onClick={() => setDraft(excluded ? [...chosen] : { exclude: [...chosen] })}
              >
                排除所选
              </Button>
            )}
          </div>
          <Input
            surface="plain"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索分支和标签"
            placeholder="搜索分支和标签"
            className="border-input placeholder:text-muted-foreground focus-visible:ring-ring/50 focus-visible:border-ring dark:bg-input/30 h-8 w-full shrink-0 rounded-md border bg-transparent px-2 py-1 text-[13px] outline-none focus-visible:ring-[3px]"
          />
          {matches?.error && (
            <p role="alert" className="text-destructive text-xs wrap-anywhere">
              {matches.error}
            </p>
          )}
          <div className="scrollbar-sleek max-h-72 min-h-0 overflow-x-hidden overflow-y-auto">
            {matches?.refs
              ?.slice()
              .sort((a, b) => Number(favorites.refs.includes(b.id)) - Number(favorites.refs.includes(a.id)))
              .map((ref) => {
                const status =
                  branchProtection(ref.id, current, workspaces) ||
                  (ref.id.startsWith('refs/tags/') ? '标签' : ref.id.startsWith('refs/remotes/') ? '远程' : '本地');
                return (
                  <div
                    key={ref.id}
                    data-graph-ref={ref.id}
                    className={cn(
                      'hover:bg-accent focus-within:bg-accent grid h-8 items-center rounded px-1',
                      legacy ? 'grid-cols-[minmax(0,1fr)_repeat(2,1.5rem)]' : 'grid-cols-[minmax(0,1fr)_repeat(3,1.5rem)]',
                    )}
                  >
                    <label className="flex h-full min-w-0 cursor-pointer items-center gap-2 px-1 text-xs">
                      <Checkbox
                        aria-label={ref.name + ' ' + status}
                        checked={chosen.has(ref.id)}
                        disabled={chosen.size >= 1000 && !chosen.has(ref.id)}
                        onCheckedChange={(checked) => {
                          const next = new Set(chosen);
                          if (checked) next.add(ref.id);
                          else next.delete(ref.id);
                          setDraft(excluded ? { exclude: [...next].sort() } : [...next].sort());
                        }}
                      />
                      <RefName name={ref.name} id={ref.id} />
                      <span className="text-muted-foreground ml-auto shrink-0 text-[11px] whitespace-nowrap">{status}</span>
                    </label>
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      tooltip
                      aria-pressed={favorites.refs.includes(ref.id)}
                      aria-label={'收藏 ' + ref.name}
                      onClick={() =>
                        saveFavorites(({ refs }) => ({
                          refs: refs.includes(ref.id) ? refs.filter((id) => id !== ref.id) : [...refs, ref.id],
                        }))
                      }
                    >
                      <Star className={cn(favorites.refs.includes(ref.id) && 'fill-current')} />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      tooltip
                      aria-label={'定位 ' + ref.name}
                      onClick={() => {
                        close();
                        locate(ref.revision);
                      }}
                    >
                      <LocateFixed />
                    </Button>
                    {!legacy && (ref.id.startsWith('refs/heads/') || (remoteDelete && ref.id.startsWith('refs/remotes/'))) && (
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        tooltip
                        aria-label={(ref.id.startsWith('refs/remotes/') ? '删除远程分支 ' : '删除分支 ') + ref.name}
                        className="hover:text-destructive"
                        disabled={disabled || !!branchProtection(ref.id, current, workspaces)}
                        onClick={() => remove(ref)}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                );
              })}
          </div>
          {batch && (
            <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t pt-2">
              <Button
                size="xs"
                variant="ghost-muted"
                className="hover:text-destructive"
                disabled={disabled}
                onClick={() => remove(null)}
              >
                <Trash2 />
                {remoteDelete ? '批量删除本地分支' : '批量删除'}
              </Button>
              {remoteDelete && (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  className="hover:text-destructive"
                  disabled={disabled}
                  onClick={() => remove(null, true)}
                >
                  <Trash2 />
                  批量删除远程分支
                </Button>
              )}
            </div>
          )}
        </PopoverContent>
      </Popover>
      {deleting !== undefined && (
        <BranchDeletion
          allowForce={allowForce}
          path={path}
          head={head}
          current={current}
          workspaces={workspaces}
          disabled={disabled}
          refresh={refresh}
          initial={deleting.ref}
          remote={deleting.remote}
          query={query}
          close={() => setDeleting(undefined)}
          deleted={deleted}
        />
      )}
    </>
  );
}

type RefProps = {
  refs: GitHistoryRef[];
  maxShown: number;
  color: string;
  current: string;
  workspaces: ReadonlyMap<string, BoardCard>;
  openTree: (card: BoardCard) => void;
  disabled: boolean;
  checkout: (ref: GitHistoryRef) => void;
  showMenu: (menu: ContextMenuState) => void;
};
export function GraphRefs({ refs, maxShown, color, current, workspaces, openTree, checkout, disabled, showMenu }: RefProps) {
  const { shown, overflow } = graphBadges(refs, current, workspaces, maxShown);
  function menu(event: MouseEvent, ref: GitHistoryRef) {
    event.stopPropagation();
    event.preventDefault();
    const tree = workspaces.get(ref.id);
    showMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { id: 'copy', label: '复制分支名称', onSelect: () => copyTextToClipboard(ref.name) },
        ...(tree
          ? [{ id: 'switch', label: '切换到工作区', onSelect: () => openTree(tree) }]
          : ref.id !== current && !ref.id.startsWith('refs/tags/')
            ? [{ id: 'checkout-branch', label: '切换分支', disabled, onSelect: () => checkout(ref) }]
            : []),
      ],
    });
  }
  function badge(ref: GitHistoryRef) {
    const tree = workspaces.get(ref.id);
    const tag = ref.id.startsWith('refs/tags/');
    const Icon = tag ? Tag : GitBranch;
    const tint = tag ? 'var(--git-graph-base-ref)' : 'var(--' + color + ')';
    return (
      <Badge
        key={ref.id}
        onContextMenu={(e) => menu(e, ref)}
        className={cn(
          'text-foreground border-foreground/25 min-w-0 shrink gap-0.5 rounded-[3px] border px-1 py-0 leading-[15px] font-normal',
          current === ref.id && 'font-semibold',
        )}
        style={{ backgroundColor: 'color-mix(in srgb, ' + tint + ' 16%, var(--background))' }}
      >
        <Icon />
        <span className="min-w-0 truncate" ref={titleOnOverflow(ref.name)}>
          {ref.name}
        </span>
        {tree && (
          <Button
            variant="plain"
            className="shrink-0"
            tooltip
            aria-label="切换到工作区"
            onClick={(e) => {
              e.stopPropagation();
              openTree(tree);
            }}
          >
            <ArrowUpRight className="size-3" />
          </Button>
        )}
      </Badge>
    );
  }
  return (
    <div className="flex max-w-[60%] min-w-0 gap-1 overflow-hidden">
      {shown.map(badge)}
      {overflow.length > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="plain"
              className="text-muted-foreground shrink-0 text-[11px]"
              aria-label={'另外 ' + overflow.length + ' 个分支或标签'}
              onClick={(e) => e.stopPropagation()}
            >
              +{overflow.length}
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label="更多分支和标签" className="w-72 p-4" onClick={(e) => e.stopPropagation()}>
            <div className="scrollbar-sleek max-h-72 space-y-1 overflow-auto">{overflow.map(badge)}</div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
