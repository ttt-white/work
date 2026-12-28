import { titleOnOverflow } from '@/chat/lib/title-on-overflow';
import { Input } from '@/chat/ui/input';
import { useEffect, useState, type MouseEvent } from 'react';
import {useSidebarPreferences} from '@/chat/lib/use-sidebar-preferences';
import { ArrowUpRight,Star,ChevronDown,LocateFixed } from 'lucide-react';
import { AppService, type GitHistoryRef } from '@/mygo';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { graphBadges, type GraphFilter } from '@/chat/lib/git-graph';
import type { BoardCard } from '@/chat/lib/workspace-board';
import { cn } from '@/lib/class-names';
import { copyTextToClipboard, type ContextMenuState } from './context-menu';

function favoriteRefs(raw:unknown){return {refs:raw&&typeof raw==='object'&&'refs' in raw&&Array.isArray(raw.refs)?raw.refs.filter((id):id is string=>typeof id==='string'):[] as string[]}}
export function GitGraphFilter({
  legacy,locate,
  path,
  filter,
  change,
}: {
  legacy:boolean;locate:(hash:string)=>void;
  path: string;
  filter: GraphFilter;
  change: (next: GraphFilter) => void;
}) {
  const [draft, setDraft] = useState<GraphFilter>();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; refs?: GitHistoryRef[]; error?: string }>();
  const open = draft !== undefined;
  const [favorites,saveFavorites]=useSidebarPreferences('work.git-graph.favorites:'+path,favoriteRefs);
  const excluded = draft!==undefined && typeof draft==='object' && !Array.isArray(draft);
  const chosen = new Set(Array.isArray(draft) ? draft : excluded?draft.exclude:[]);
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
    if (next !== undefined) change(typeof next==='object'&&!(Array.isArray(next)?next:next.exclude).length?'all':next);
  }
  return (
    <Popover open={open} onOpenChange={(next) => (next ? setDraft(filter) : close(draft))}>
      <PopoverTrigger asChild>
        <Button size="toolbar" variant="outline" data-git-filter="">
          {filter === 'head' ? '当前分支' : filter === 'all' ? '所有分支' : !Array.isArray(filter)?'排除分支':'选定分支'}<ChevronDown/>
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
          {!legacy&&<Button size="sm" variant={excluded?'secondary':'ghost'} aria-pressed={excluded} onClick={()=>setDraft(excluded?[...chosen]:{exclude:[...chosen]})}>排除所选</Button>}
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
          {matches?.refs?.slice().sort((a,b)=>Number(favorites.refs.includes(b.id))-Number(favorites.refs.includes(a.id))).map((ref) => (
            <div key={ref.id} className="flex items-center"><label className="hover:bg-accent flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1.5 text-xs">
              <Checkbox
                checked={chosen.has(ref.id)}
                disabled={chosen.size >= 1000 && !chosen.has(ref.id)}
                onCheckedChange={(checked) => {
                  const next = new Set(chosen);
                  if (checked) next.add(ref.id);
                  else next.delete(ref.id);
                  setDraft(excluded?{exclude:[...next].sort()}:[...next].sort());
                }}
              />
              <span className="truncate" title={ref.id}>{ref.name}</span><span className="text-muted-foreground ml-auto text-[10px]">{ref.id.startsWith('refs/tags/')?'标签':ref.id.startsWith('refs/remotes/')?'远程':'本地'}</span>
            </label><Button variant="ghost-muted" size="icon-xs" tooltip aria-pressed={favorites.refs.includes(ref.id)} aria-label={'收藏 '+ref.name} onClick={()=>saveFavorites(({refs})=>({refs:refs.includes(ref.id)?refs.filter(id=>id!==ref.id):[...refs,ref.id]}))}><Star className={cn(favorites.refs.includes(ref.id)&&'fill-current')}/></Button><Button size="icon-xs" variant="ghost-muted" tooltip aria-label={'定位 '+ref.name} onClick={()=>{close();locate(ref.revision)}}><LocateFixed/></Button></div>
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
