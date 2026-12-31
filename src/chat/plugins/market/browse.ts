// Adapted from Orca's catalog/use-plugin-browse-list (see resources/licenses/orca.txt).
import { useLayoutEffect, useState, type RefObject } from 'react';
import type { CatalogTab, PluginListFilter } from './catalog-filter';
import type { PluginListEntry as Entry } from './market';

const PAGE_SIZE = 30;
export function scrollingAncestor(element: HTMLElement) {
  let scroller = element.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  return scroller;
}

// Measure the actual workbench pane, which can be narrower than the window.
export function useMarketSplit(body: RefObject<HTMLDivElement | null>, embedded: boolean) {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || embedded) return;
    const measure = () => setWide(node.clientWidth >= 800);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [body, embedded]);
  return !embedded && wide;
}

export const catalogSorts = { default: '默认排序', popular: '安装最多', newest: '最新上架', name: '名称' };
export type PluginCatalogSort = keyof typeof catalogSorts;
const collator = new Intl.Collator('zh-CN', { sensitivity: 'base', numeric: true });

function compareEntries(a: Entry, b: Entry, sort: PluginCatalogSort) {
  if (sort === 'default' && a.installed) return Number(!!b.installed?.update) - Number(!!a.installed.update);
  if (sort === 'name') return collator.compare(a.name, b.name);
  const primary = sort === 'newest' ? (b.addedAt ?? 0) - (a.addedAt ?? 0) : (b.installCount ?? 0) - (a.installCount ?? 0);
  return primary || a.catalogOrder - b.catalogOrder;
}

export function usePluginBrowseList(
  entries: Entry[],
  tab: CatalogTab,
  query: string,
  filter: PluginListFilter,
  embedded: boolean,
) {
  const [sort, setSort] = useState<PluginCatalogSort>('default');
  const listKey = JSON.stringify([tab, query, [...filter.categories], [...filter.sourceIds], sort]);
  const installed = tab === 'available' ? [] : entries.filter((e) => e.installed && (tab !== 'updates' || e.installed.update));
  const rows = tab === 'installed' || tab === 'updates' ? [] : entries.filter((e) => !e.installed);
  installed.sort((a, b) => compareEntries(a, b, sort));
  rows.sort((a, b) => compareEntries(a, b, sort));
  // A search expands matching groups without changing the user's default view.
  const filtered = !!query || !!filter.categories.size || !!filter.sourceIds.size || tab !== 'all';
  const [groups, setGroups] = useState<{ installed: boolean; browse?: boolean }>({ installed: true });
  const [results, setResults] = useState({ listKey, installed: true, browse: true });
  if (results.listKey !== listKey) setResults({ listKey, installed: true, browse: true });
  const expanded = filtered ? results : groups;
  const expand = (group: 'installed' | 'browse', open: boolean) => {
    if (filtered) setResults({ ...results, [group]: open });
    else setGroups({ ...groups, [group]: open });
  };
  // Keep pagination in the market while the detail view is open.
  const [page, setPage] = useState({ listKey, shown: PAGE_SIZE });
  if (page.listKey !== listKey) setPage({ listKey, shown: PAGE_SIZE });
  const browseOpen = expanded.browse ?? (!embedded || !installed.length);
  return {
    installed,
    rows,
    sort,
    setSort,
    listKey,
    expand,
    installedOpen: expanded.installed,
    browseOpen,
    first: (expanded.installed && installed[0]) || (browseOpen && rows[0]) || undefined,
    shown: page.shown,
    loadMore: () => setPage({ listKey, shown: page.shown + PAGE_SIZE }),
  };
}
