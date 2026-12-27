// Adapted from Orca's catalog/use-plugin-browse-list and plugin-catalog-highlights (see resources/licenses/orca.txt).
import { useEffect, useRef, useState } from 'react';
import type { PluginListEntry as Entry } from './market';
import { pluginCategoryLabel, pluginFilterKinds, type PluginListFilter } from './catalog-filter';

export const PAGE_SIZE = 30;
export function scrollingAncestor(element: HTMLElement) {
  let scroller = element.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  return scroller;
}
export type PluginCatalogSort = 'popular' | 'newest' | 'name';
export type PluginHighlightView = { highlight: 'new' } | { highlight: 'popular'; popularKeys: ReadonlySet<string> };
const looks = new Set(['themes', 'icons', 'languages', 'translations']);
const themes = ['themes', 'icons'];
const byKey = (a: Entry, b: Entry) => (a.pluginKey < b.pluginKey ? -1 : a.pluginKey > b.pluginKey ? 1 : 0);
const mostInstalled = (a: Entry, b: Entry) => (b.installCount ?? 0) - (a.installCount ?? 0);
function age(entry: Entry, now: number) {
  const added = entry.addedAt;
  return added && Number.isFinite(added) && added > 0 && added <= now + 3600000
    ? Math.max(0, now - added)
    : Number.MAX_SAFE_INTEGER;
}
export function addedLabel(entry: Entry, now: number) {
  const hours = Math.floor(age(entry, now) / 3600000);
  if (hours < 1) return '刚刚添加';
  if (hours < 24) return hours + ' 小时前添加';
  return Math.floor(hours / 24) + ' 天前添加';
}
function fresh(entry: Entry, now: number) {
  return age(entry, now) <= 7 * 86400000;
}
export function chartEntries(entries: readonly Entry[], now: number) {
  const offered = entries.filter(
    (e) => e.catalogIds.length && !e.installed && !e.row.otherInstall && !e.row.release.manifest.problems.length,
  );
  const ranked = offered.filter((e) => e.installCount && e.installCount > 0).sort((a, b) => mostInstalled(a, b) || byKey(a, b));
  const tools = ranked.filter((e) => {
    const kinds = pluginFilterKinds(e);
    return kinds.size === 0 || [...kinds].some((k) => !looks.has(k));
  });
  return {
    popular: tools.slice(0, 12),
    popularKeys: new Set(tools.map((e) => e.pluginKey)),
    themes: ranked.filter((e) => themes.some((k) => pluginFilterKinds(e).has(k))).slice(0, 4),
    newlyAdded: offered
      .filter((e) => fresh(e, now))
      .sort((a, b) => mostInstalled(a, b) || age(a, now) - age(b, now) || byKey(a, b))
      .slice(0, 6),
  };
}
const collator = new Intl.Collator('zh-CN', { sensitivity: 'base', numeric: true });
export function usePluginBrowseList(
  candidates: Entry[],
  filter: string,
  query: string,
  listFilter: PluginListFilter,
  setListFilter: (filter: PluginListFilter) => void,
) {
  const [now, tick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const [sort, setSort] = useState<PluginCatalogSort>('popular');
  const viewKey = JSON.stringify([filter, query, [...listFilter.categories], [...listFilter.sourceIds]]);
  const [view, setView] = useState<(PluginHighlightView & { key: string }) | null>(null);
  if (view && view.key !== viewKey) setView(null);
  const highlight = view?.highlight ?? null;
  const listKey = JSON.stringify([viewKey, sort, highlight]);
  // Keep the loaded page in the market, which stays mounted while visiting a detail.
  const [page, setPage] = useState({ listKey, shown: PAGE_SIZE });
  if (page.listKey !== listKey) setPage({ listKey, shown: PAGE_SIZE });
  const ref = useRef<HTMLDivElement>(null);
  const [request, scroll] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!request || !el) return;
    el.querySelector<HTMLElement>('[role="combobox"]')?.focus({ preventScroll: true });
    const scroller = scrollingAncestor(el);
    if (!scroller) return;
    const offset = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTo({
      top: scroller.scrollTop + offset - (parseFloat(scroller.style.scrollPaddingTop) || 0) - 8,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }, [request]);
  const rows = candidates
    .filter((e) => !view || (view.highlight === 'popular' ? view.popularKeys.has(e.pluginKey) : fresh(e, now)))
    .sort((a, b) => {
      if (sort === 'name') return collator.compare(a.name, b.name) || byKey(a, b);
      const primary = sort === 'newest' ? age(a, now) - age(b, now) : mostInstalled(a, b);
      return primary || (sort === 'popular' && highlight === 'popular' ? 0 : a.catalogOrder - b.catalogOrder) || byKey(a, b);
    });
  const title = query
    ? '结果'
    : highlight === 'new'
      ? '本周新增'
      : highlight === 'popular'
        ? '热门'
        : [...listFilter.categories].map(pluginCategoryLabel).join(' · ') || '所有插件';
  return {
    rows,
    singleLocal: rows.length === 1 && !rows[0]?.catalogIds.length,
    sort,
    setSort,
    ref,
    listKey,
    title,
    now,
    highlight,
    shown: page.shown,
    loadMore: () => setPage({ listKey, shown: page.shown + PAGE_SIZE }),
    showEverything: () => setView(null),
    seeAll: (next: PluginHighlightView) => {
      setView({ key: viewKey, ...next });
      setSort('popular');
      scroll((i) => i + 1);
    },
    seeThemes: () => {
      setView(null);
      setSort('popular');
      setListFilter({
        ...listFilter,
        categories: new Set(themes.filter((k) => candidates.some((e) => pluginFilterKinds(e).has(k)))),
      });
      scroll((i) => i + 1);
    },
  };
}
