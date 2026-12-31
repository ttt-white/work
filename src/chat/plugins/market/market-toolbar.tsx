import { ListFilter, Search, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { cn } from '@/lib/class-names';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { SelectField } from '../../ui/select';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group';
import { catalogSorts, scrollingAncestor, type PluginCatalogSort } from './browse';
import {
  NO_PLUGIN_LIST_FILTER,
  pluginCategoryLabel,
  pluginFilterSize,
  type CatalogTab,
  type PluginListFilter,
} from './catalog-filter';
import type { CatalogSource } from './market';

const states = { all: '全部', installed: '已安装', available: '未安装', updates: '更新' };
type FilterProps = {
  tab: CatalogTab;
  onTab: (value: CatalogTab) => void;
  updates: number;
  sources: CatalogSource[];
  categories: readonly string[];
  filter: PluginListFilter;
  onFilter: (value: PluginListFilter) => void;
  sort: PluginCatalogSort;
  onSort: (value: PluginCatalogSort) => void;
};

function CatalogFilters({ tab, onTab, updates, sources, categories, filter, onFilter, sort, onSort }: FilterProps) {
  const prefix = useId();
  const count = pluginFilterSize(filter);
  const active = count > 0 || sort !== 'default' || tab !== 'all';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="muted-field-icon"
          size="icon-xs"
          aria-label="筛选和排序"
          className={cn('relative', active && 'bg-(--work-selection) text-(--work-selection-foreground)')}
        >
          <ListFilter className="size-4" />
          {active && <span aria-hidden className="bg-primary absolute top-0.5 right-0.5 size-1.5 rounded-full" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        tone="menu"
        aria-label="筛选和排序"
        collisionPadding={8}
        className="scrollbar-sleek flex max-h-(--radix-popover-content-available-height) w-72 max-w-[calc(100vw-1rem)] flex-col gap-3 overflow-y-auto p-3 [&>*]:shrink-0"
      >
        <ToggleGroup
          type="single"
          aria-label="显示插件"
          className="bg-muted w-full rounded-md p-0.5"
          value={tab}
          size="xs"
          spacing={1}
          onValueChange={(value) => {
            if (Object.hasOwn(states, value)) onTab(value as CatalogTab);
          }}
        >
          {(Object.keys(states) as CatalogTab[]).map((key) =>
            key !== 'updates' || updates ? (
              <ToggleGroupItem
                key={key}
                value={key}
                className="data-[state=on]:bg-background text-muted-foreground flex-1 px-1 text-xs data-[state=on]:shadow-xs"
              >
                {states[key]}
              </ToggleGroupItem>
            ) : null,
          )}
        </ToggleGroup>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] font-medium">排序</span>
          <SelectField
            label="插件排序"
            size="xs"
            className="w-auto"
            options={catalogSorts}
            value={sort}
            change={(key) => {
              if (Object.hasOwn(catalogSorts, key)) onSort(key as PluginCatalogSort);
            }}
          />
        </div>
        {categories.length > 0 && (
          <fieldset className="min-w-0">
            <legend className="mb-1.5 text-[13px] font-medium">类别</legend>
            <ToggleGroup
              type="multiple"
              aria-label="类别"
              size="xs"
              spacing={1}
              variant="segmented"
              className="flex-wrap"
              value={[...filter.categories]}
              onValueChange={(next) => onFilter({ ...filter, categories: new Set(next) })}
            >
              {categories.map((key) => (
                <ToggleGroupItem key={key} value={key} className="max-w-full rounded-md text-xs">
                  <span className="truncate">{pluginCategoryLabel(key)}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </fieldset>
        )}
        {sources.length > 0 && (
          <fieldset className="min-w-0">
            <legend className="mb-1 text-[13px] font-medium">目录来源</legend>
            {sources.map(({ id, name }, index) => (
              <label
                key={id}
                htmlFor={prefix + index}
                className="hover:bg-accent -mx-1 flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5"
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
        )}
        <Button
          variant="secondary"
          size="toolbar"
          disabled={!active}
          onClick={() => {
            onTab('all');
            onFilter(NO_PLUGIN_LIST_FILTER);
            onSort('default');
          }}
        >
          清除筛选
        </Button>
      </PopoverContent>
    </Popover>
  );
}

type Props = FilterProps & {
  query: string;
  onQuery: (value: string) => void;
  input: RefObject<HTMLInputElement | null>;
  status: ReactNode;
  children: ReactNode;
};

export function MarketToolbar({ query, onQuery, input, status, children, ...filters }: Props) {
  const { tab, filter, sort } = filters;
  const bar = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLDivElement>(null);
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
  }, [query, tab, filter, sort]);
  return (
    <div ref={section} className="min-w-0">
      <div ref={bar} className="bg-background sticky top-0 z-20 flex min-w-0 flex-col gap-1.5 px-1 py-2">
        <div className="work-search h-8 gap-1.5 pr-1">
          <Search className="size-3.5 shrink-0" aria-hidden />
          <div className="relative min-w-0 flex-1">
            <Input
              ref={input}
              aria-label="搜索插件"
              placeholder={tab === 'installed' ? '搜索已安装的插件' : '搜索插件'}
              surface="embedded"
              spellCheck={false}
              adornment={query ? 'trailing' : 'none'}
              className="text-foreground text-[13px] md:text-[13px]"
              value={query}
              onChange={(event) => onQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowDown' || event.nativeEvent.isComposing) return;
                const first = section.current?.querySelector<HTMLElement>('[data-plugin-row-name]');
                if (first) {
                  event.preventDefault();
                  first.focus();
                }
              }}
            />
            {query && (
              <Button
                type="button"
                size="icon-xs"
                variant="muted-field-icon"
                className="absolute top-1/2 right-0 -translate-y-1/2"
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
          <CatalogFilters {...filters} />
        </div>
        {(tab !== 'all' || pluginFilterSize(filter) > 0 || sort !== 'default') && (
          <Button
            size="xs"
            variant="ghost-muted"
            className="max-w-full self-start"
            aria-label="重置筛选和排序"
            onClick={() => {
              filters.onTab('all');
              filters.onFilter(NO_PLUGIN_LIST_FILTER);
              filters.onSort('default');
              input.current?.focus({ preventScroll: true });
            }}
          >
            <span className="truncate">
              {[
                tab !== 'all' && states[tab],
                ...[...filter.categories].map(pluginCategoryLabel),
                filter.sourceIds.size > 0 && filter.sourceIds.size + ' 个目录',
                sort !== 'default' && catalogSorts[sort],
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <X data-icon="inline-end" />
          </Button>
        )}
        {status}
      </div>
      <div
        className="min-w-0"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-plugin-row-name')) return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-plugin-row-name]')];
          const index = items.indexOf(event.target);
          event.preventDefault();
          if (event.key === 'ArrowUp' && index === 0) input.current?.focus();
          else items[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
        }}
      >
        {children}
      </div>
    </div>
  );
}
