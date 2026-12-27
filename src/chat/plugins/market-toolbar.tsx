import { ListFilter, RefreshCw, Search, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';
import { scrollingAncestor } from './browse';
import { CategoryIcon } from './card-chips';
import { pluginCategoryLabel, type CatalogTab, type PluginListFilter } from './catalog-filter';
import type { CatalogSource } from './market';

type SourcesProps = { sources: CatalogSource[]; filter: PluginListFilter; onFilter: (value: PluginListFilter) => void };
function SourcePicker({ sources, filter, onFilter }: SourcesProps) {
  const prefix = useId();
  const count = filter.sourceIds.size;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant={count ? 'secondary' : 'ghost-muted'} size="toolbar" aria-label="按目录筛选" tooltip>
          <ListFilter />
          {count > 0 && <span className="tabular-nums">{count}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" tone="menu" aria-label="按目录筛选" className="w-72 max-w-[calc(100vw-1rem)]">
        <fieldset className="scrollbar-sleek max-h-[min(55dvh,20rem)] min-w-0 overflow-y-auto">
          <legend className="work-section-title px-2 py-1.5">目录</legend>
          {sources.map(({ id, name }, index) => (
            <label
              key={id}
              htmlFor={prefix + index}
              className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5"
            >
              <Checkbox
                id={prefix + index}
                checked={filter.sourceIds.has(id)}
                onCheckedChange={(checked) => {
                  const sourceIds = new Set(filter.sourceIds);
                  if (checked === true) sourceIds.add(id);
                  else sourceIds.delete(id);
                  onFilter({ ...filter, sourceIds });
                }}
              />
              <span className="min-w-0 text-[13px] wrap-anywhere">
                {name}
                {name !== id && <span className="text-muted-foreground block text-xs">{id}</span>}
              </span>
            </label>
          ))}
        </fieldset>
        <Button
          variant="ghost-muted"
          size="toolbar"
          disabled={!count}
          className="mt-1 w-full"
          onClick={() => onFilter({ ...filter, sourceIds: new Set() })}
        >
          清除筛选
        </Button>
      </PopoverContent>
    </Popover>
  );
}

const states = { all: '全部', installed: '已安装', available: '未安装', updates: '更新' };
type Props = SourcesProps & {
  tab: CatalogTab;
  onTab: (value: CatalogTab) => void;
  onReselect: () => void;
  query: string;
  onQuery: (value: string) => void;
  input: RefObject<HTMLInputElement | null>;
  categories: readonly string[];
  total: number;
  loading: boolean;
  installed: number;
  updates: number;
  updateAll: (() => void) | undefined;
  refreshing: boolean;
  refresh: () => void;
  status: ReactNode;
  children: ReactNode;
};

export function MarketToolbar({
  tab,
  onTab,
  onReselect,
  query,
  onQuery,
  input,
  categories,
  total,
  loading,
  installed,
  updates,
  updateAll,
  filter,
  onFilter,
  sources,
  refreshing,
  refresh,
  status,
  children,
}: Props) {
  const bar = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLDivElement>(null);
  const counts = { all: total, installed, updates, available: null };
  // Both the settings page and the standalone market own their scrolling region.
  useLayoutEffect(() => {
    const header = bar.current;
    const viewport = header && scrollingAncestor(header);
    if (!header || !viewport) return;
    const previous = viewport.style.scrollPaddingTop;
    const sync = () => {
      viewport.style.scrollPaddingTop = header.offsetHeight + 'px';
    };
    const observer = new ResizeObserver(sync);
    observer.observe(header);
    sync();
    return () => {
      observer.disconnect();
      viewport.style.scrollPaddingTop = previous;
    };
  }, []);
  useLayoutEffect(() => {
    const list = section.current;
    const viewport = list && scrollingAncestor(list);
    if (!list || !viewport) return;
    const top = list.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    if (top < 0) viewport.scrollTop += top;
  }, [query, tab, filter]);
  return (
    <Tabs
      ref={section}
      className="@container/catalog -mt-2 min-w-0"
      value={tab}
      onValueChange={(value) => {
        if (Object.hasOwn(states, value)) onTab(value as CatalogTab);
      }}
    >
      <div ref={bar} className="bg-background sticky top-0 z-20 flex min-w-0 flex-col gap-2 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <TabsList aria-label="插件筛选">
            {(Object.keys(states) as CatalogTab[]).map((key) => {
              if (key === 'updates' && !updates) return null;
              const count = counts[key];
              return (
                <TabsTrigger value={key} key={key} onClick={key === 'all' && tab === 'all' ? onReselect : undefined}>
                  {states[key]}
                  {count !== null && (
                    <span className="text-muted-foreground min-w-2 font-normal tabular-nums @max-[22rem]/catalog:sr-only">
                      {loading ? (
                        <span className="bg-foreground/10 block h-3 rounded-sm" aria-hidden />
                      ) : (
                        count.toLocaleString('zh-CN')
                      )}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          <div className="work-search relative ml-auto flex-1 basis-48 pr-7 @max-[41rem]/catalog:order-last @max-[41rem]/catalog:basis-full">
            <Search className="size-3.5 shrink-0" aria-hidden />
            <Input
              ref={input}
              aria-label="搜索插件"
              placeholder="搜索插件"
              surface="embedded"
              spellCheck={false}
              className="text-foreground min-w-0 flex-1 text-[13px] md:text-[13px]"
              value={query}
              onChange={(event) => onQuery(event.currentTarget.value)}
            />
            {query && (
              <Button
                type="button"
                size="icon-xs"
                variant="muted-field-icon"
                className="absolute right-0.5"
                aria-label="清除搜索"
                onClick={() => {
                  onQuery('');
                  input.current?.focus({ preventScroll: true });
                }}
              >
                <X />
              </Button>
            )}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {updateAll && (
              <Button size="toolbar" variant="outline" onClick={updateAll}>
                全部更新…
              </Button>
            )}
            {!!sources.length && <SourcePicker sources={sources} filter={filter} onFilter={onFilter} />}
            <Button size="icon-toolbar" variant="ghost-muted" disabled={refreshing} aria-label="刷新目录" onClick={refresh}>
              <RefreshCw className={refreshing ? 'motion-safe:animate-spin' : undefined} />
            </Button>
          </div>
        </div>
        {loading ? (
          <div aria-hidden className="flex h-6 items-center px-2">
            <span className="bg-muted h-3 w-20 rounded" />
          </div>
        ) : (
          !!categories.length && (
            <ToggleGroup
              type="multiple"
              aria-label="类别"
              variant="segmented"
              size="xs"
              spacing={1}
              className="scrollbar-sleek max-h-[max(3.25rem,18dvh)] max-w-full flex-wrap overflow-y-auto"
              value={[...filter.categories]}
              onValueChange={(next) => {
                const added = next.find((key) => !filter.categories.has(key));
                onFilter({ ...filter, categories: new Set(added ? [added] : next) });
              }}
            >
              {categories.map((key) => (
                <ToggleGroupItem key={key} value={key} className="work-segment max-w-full">
                  <CategoryIcon category={key} />
                  <span className="truncate">{pluginCategoryLabel(key)}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )
        )}
        {status}
      </div>
      <TabsContent value={tab} className="min-w-0 pt-2 outline-none">
        {children}
      </TabsContent>
    </Tabs>
  );
}
