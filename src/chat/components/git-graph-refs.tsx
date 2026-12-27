import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { useEffect, useState, type MouseEvent } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { AppService, type GitHistoryRef } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { graphBadges, type GraphFilter } from '@/chat/lib/git-graph';
import type { BoardCard } from '@/chat/lib/workspace-board';
import { cn } from '@/lib/class-names';
import { copyTextToClipboard, type ContextMenuState } from './context-menu';

export function GitGraphFilter({
  path,
  filter,
  change,
}: {
  path: string;
  filter: GraphFilter;
  change: (next: GraphFilter) => void;
}) {
  const [draft, setDraft] = useState<GraphFilter>();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; refs?: GitHistoryRef[]; error?: string }>();
  const open = draft !== undefined;
  const chosen = new Set(Array.isArray(draft) ? draft : []);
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
    if (next !== undefined) change(Array.isArray(next) && !next.length ? 'all' : next);
  }
  return (
    <Popover open={open} onOpenChange={(next) => (next ? setDraft(filter) : close(draft))}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" data-git-filter="">
          {filter === 'head' ? '当前分支' : filter === 'all' ? '所有分支' : '选定分支'}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-1rem)] space-y-2 p-4"
        onEscapeKeyDown={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => close('all')}>
            所有分支
          </Button>
          <Button size="sm" variant="ghost" onClick={() => close('head')}>
            当前分支
          </Button>
        </div>
        <Input surface="plain"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索分支和标签"
          placeholder="搜索分支和标签"
          className="border-input placeholder:text-muted-foreground focus-visible:ring-ring/50 focus-visible:border-ring dark:bg-input/30 h-8 w-full rounded-md border bg-transparent px-2 py-1 text-[13px] outline-none focus-visible:ring-[3px]"
        />
        {matches?.error && (
          <p role="alert" className="text-destructive text-xs wrap-anywhere">
            {matches.error}
          </p>
        )}
        <div className="scrollbar-sleek max-h-[min(18rem,calc(var(--radix-popover-content-available-height)-8rem))] overflow-auto">
          {matches?.refs?.map((ref) => (
            <label key={ref.id} className="hover:bg-accent flex items-center gap-2 rounded px-2 py-1.5 text-xs">
              <Checkbox
                checked={chosen.has(ref.id)}
                disabled={chosen.size >= 1000 && !chosen.has(ref.id)}
                onCheckedChange={(checked) => {
                  const next = new Set(chosen);
                  if (checked) next.add(ref.id);
                  else next.delete(ref.id);
                  setDraft([...next].sort());
                }}
              />
              <span className="truncate">{ref.name}</span>
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

type RefProps = {
  refs: GitHistoryRef[];
  current: string;
  workspaces: ReadonlyMap<string, BoardCard>;
  openTree: (card: BoardCard) => void;
  disabled: boolean;
  checkout: (ref: GitHistoryRef) => void;
  showMenu: (menu: ContextMenuState) => void;
};
export function GraphRefs({ refs, current, workspaces, openTree, checkout, disabled, showMenu }: RefProps) {
  const { shown, overflow } = graphBadges(refs, current, workspaces);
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
    return (
      <span
        key={ref.id}
        onContextMenu={(e) => menu(e, ref)}
        className={cn(
          'text-muted-foreground inline-flex max-w-full min-w-0 shrink items-center gap-1 rounded-full border px-1.5 text-[11px]',
          current === ref.id && 'bg-accent text-foreground font-medium',
        )}
      >
        <span className="min-w-0 truncate" ref={titleOnOverflow(ref.name)}>
          {ref.name}
        </span>
        {tree && (
          <Button variant="plain"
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
      </span>
    );
  }
  return (
    <div className="flex min-w-0 gap-1 overflow-hidden pr-2">
      {shown.map(badge)}
      {overflow.length > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="plain"
              className="text-muted-foreground shrink-0 text-[11px]"
              aria-label={'另外 ' + overflow.length + ' 个分支或标签'}
              onClick={(e) => e.stopPropagation()}
            >
              +{overflow.length}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-4" onClick={(e) => e.stopPropagation()}>
            <div className="scrollbar-sleek max-h-72 space-y-1 overflow-auto">{overflow.map(badge)}</div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
