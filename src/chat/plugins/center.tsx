import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PluginService } from '../../mygo';
import { useShellActions } from '../store';
import { IS_MAC, workbenchShortcutTargetAllows } from '../shared/lib/workbench-shortcuts';
import { Button } from '../ui/button';
import { usePlugins, refreshPlugins } from './client';
import { releaseKey } from './model';
import { catalogName, catalogSources, entryMatches, marketEntries } from './market/market';
import { MarketFrame } from './market/market-frame';
import { useMarketSplit, usePluginBrowseList } from './market/browse';
import { useMarketCards, useMarketContent } from './market/market-loader';
import { useMarketOperations } from './market/use-market-operations';
import { clearSuggestion, suggestedPluginSearch } from './market/suggestion-preferences';
import {
  catalogCategories,
  matchesPluginFilter,
  NO_PLUGIN_LIST_FILTER,
  pluginFilterSize,
  reconcilePluginFilter,
  type CatalogTab,
} from './market/catalog-filter';
import { MarketActions, MarketPreferences } from './market/market-actions';
import { CatalogNotice, EmptyMarket } from './market/market-feedback';
import { MarketToolbar } from './market/market-toolbar';
import { MarketResults } from './market/market-results';

export default function PluginCenter({ embedded = false, target }: { embedded?: boolean; target?: string | null | undefined }) {
  const actions = useShellActions();
  const { snapshot: live, lastCatalog, error: loadError } = usePlugins();
  const snapshot = live ?? lastCatalog;
  const stale = !live && !!lastCatalog;
  const [query, search] = useState(suggestedPluginSearch);
  const [chosen, setTab] = useState<CatalogTab>('all');
  const [filter, setFilter] = useState(NO_PLUGIN_LIST_FILTER);
  const [menu, setMenu] = useState(false);
  if (stale && menu) setMenu(false);
  const input = useRef<HTMLInputElement>(null);
  const { content: cards, failed: cardsFailed, retry: retryCards } = useMarketCards();
  const { content, failed: contentFailed, retry } = useMarketContent();
  const [pages, navigate] = useState<{ key: string; logs: boolean }[]>(() => {
    const match = target?.match(/^plugin-(log|setting):(.+)$/);
    return match ? [{ key: match[2]!, logs: match[1] === 'log' }] : [];
  });
  const body = useRef<HTMLDivElement>(null);
  const positions = useRef<{ scroll: number; key: string }[]>([]);
  const all = useMemo(() => (snapshot ? marketEntries(snapshot) : []), [snapshot]);
  const entries = useMemo(
    () => (snapshot && filter.sourceIds.size ? marketEntries(snapshot, filter.sourceIds) : all),
    [snapshot, filter.sourceIds, all],
  );
  // A different catalog may describe the same key with its own categories.
  // Keep the original choices available until the selected source is cleared.
  const categories = useMemo(() => catalogCategories(entries === all ? all : [...all, ...entries]), [all, entries]);
  const validFilter = useMemo(
    () => (snapshot ? reconcilePluginFilter(filter, categories, snapshot.catalogs) : filter),
    [filter, categories, snapshot],
  );
  if (validFilter !== filter) setFilter(validFilter);
  const updates = all.filter((e) => e.installed?.update);
  const wide = useMarketSplit(body, embedded);
  const split = wide && (!snapshot || !!all.length);
  const tab = chosen === 'updates' && !updates.length ? 'installed' : chosen;
  const requested = pages.at(-1);
  const opened = content && requested;
  const browsing = tab === 'available' || tab === 'all';
  const narrowed = Boolean(query.trim() || pluginFilterSize(filter));
  const matches = entries.filter((e) => matchesPluginFilter(e, filter) && (!query.trim() || entryMatches(e, query)));
  const browse = usePluginBrowseList(matches, tab, query.trim(), filter, embedded);
  const count = browse.installed.length + browse.rows.length;
  const detail = opened ? entries.find((e) => e.pluginKey === opened.key) : split && cards ? browse.first : undefined;
  const loading = !snapshot;
  const failedCatalog = !!snapshot?.catalogs.some((source) => source.warning);
  const resetFilters = () => {
    leavePending();
    search('');
    setFilter(NO_PLUGIN_LIST_FILTER);
    input.current?.focus({ preventScroll: true });
  };
  const scrollerFor = useCallback((panel: boolean) => {
    const node = body.current;
    if (!node) return null;
    if (!panel) return node.querySelector<HTMLElement>('[data-plugin-list-pane]');
    // Wide details scroll beside the metadata. Stacked details scroll as one tab panel.
    const overview = node.querySelector<HTMLElement>('[data-plugin-detail-scroll]');
    if (overview && getComputedStyle(overview).overflowY === 'auto') return overview;
    return node.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]');
  }, []);
  function openEntry(key: string, logs = false) {
    if (requested && !content) return;
    positions.current = [{ scroll: scrollerFor(false)?.scrollTop ?? 0, key }];
    navigate([{ key, logs }]);
  }
  function openRelated(key: string) {
    if (!detail) return;
    if (!opened) positions.current = [{ scroll: scrollerFor(false)?.scrollTop ?? 0, key: detail.pluginKey }];
    positions.current.push({ scroll: scrollerFor(true)?.scrollTop ?? 0, key });
    navigate([...(opened ? pages : [{ key: detail.pluginKey, logs: false }]), { key, logs: false }]);
  }
  const back = useCallback(() => navigate((stack) => stack.slice(0, -1)), []);
  const ops = useMarketOperations(
    live,
    openEntry,
    (key) => {
      if (opened?.key === key) return;
      if (filter.sourceIds.size) setFilter(NO_PLUGIN_LIST_FILTER);
      openEntry(key);
    },
    (key) => {
      if (opened?.key === key) back();
    },
  );
  const { handlers, mode, show, error } = ops;
  const pendingContent = !content && (!!mode || !!requested);
  const leavePending = () => {
    if (pendingContent && mode) show(null);
    if (requested) {
      positions.current = [];
      navigate([]);
    }
  };
  useEffect(() => {
    clearSuggestion();
  }, []);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node) return;
    const scroller = scrollerFor(!!opened);
    const prior = positions.current[pages.length];
    positions.current.length = pages.length;
    if (prior) {
      if (scroller && (!split || opened)) scroller.scrollTop = prior.scroll;
      const key = CSS.escape(prior.key);
      const selector = opened ? '[data-related-plugin="' + key + '"]' : '[data-plugin-key="' + key + '"] [data-plugin-row-name]';
      const target = node.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else if (opened || split) {
      const panel = scrollerFor(true);
      if (panel) panel.scrollTop = 0;
    }
  }, [opened, pages.length, detail?.pluginKey, split, scrollerFor]);
  useEffect(() => {
    function navigateBack(e: KeyboardEvent) {
      const shortcut =
        requested &&
        !mode &&
        !e.ctrlKey &&
        !e.shiftKey &&
        ((e.altKey && !e.metaKey && e.key === 'ArrowLeft') || (IS_MAC && e.metaKey && !e.altKey && e.key === '[')) &&
        workbenchShortcutTargetAllows(e);
      if (
        (e.key !== 'Escape' && !shortcut) ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        (mode && content && live) ||
        menu ||
        // Radix leaves the closed menu in the DOM during its exit animation.
        // Escape already belongs to the pending action at that point.
        document.querySelector(':is([role=dialog],[role=alertdialog],[role=menu],[role=listbox]):not([data-state=closed])')
      )
        return;
      if (requested || mode || !embedded) {
        e.preventDefault();
        e.stopPropagation();
        if (mode) show(null);
        else if (requested) back();
        else actions.closeSettings();
      }
    }
    window.addEventListener('keydown', navigateBack, true);
    return () => window.removeEventListener('keydown', navigateBack, true);
  }, [requested, content, mode, menu, embedded, actions, back, show, live]);
  const refresh = () => (live ? handlers.run(() => PluginService.checkUpdates()) : void refreshPlugins());
  const sources = snapshot ? catalogSources(snapshot) : [];
  const notices = snapshot?.catalogs.map((c) =>
    c.warning ? (
      <CatalogNotice
        key={c.url}
        tone={c.checked ? 'warning' : 'error'}
        title={(c.checked ? '无法刷新 ' : '无法加载 ') + catalogName(c) + '。'}
        body={c.warning + (c.checked ? ' 显示的是 ' + new Date(c.checked).toLocaleString() + ' 的副本' : '')}
        actions={
          !stale && (
            <>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => handlers.run(() => PluginService.refreshCatalog(c.url))}
                disabled={handlers.checking}
              >
                重试
              </Button>
              <Button variant="ghost" size="xs" onClick={() => show('sources')}>
                来源…
              </Button>
            </>
          )
        }
      />
    ) : null,
  );
  const header = stale ? (
    <div role="status" title={loadError} className="text-status-warning-text flex items-center gap-1 text-xs">
      暂时只读
      {!opened && (
        <Button size="xs" variant="ghost" onClick={refresh}>
          重试
        </Button>
      )}
    </div>
  ) : (
    <MarketActions
      snapshot={live}
      ops={ops}
      embedded={embedded}
      open={menu}
      onOpenChange={setMenu}
      refresh={refresh}
      refreshing={handlers.checking || loading}
    />
  );
  const operationError = !mode && error && (
    <CatalogNotice
      title={error}
      body=""
      tone="error"
      actions={
        <Button size="xs" variant="ghost" onClick={() => show(null)}>
          关闭
        </Button>
      }
    />
  );
  const panel =
    content && snapshot && (detail || opened) ? (
      <>
        {stale && opened && (
          <CatalogNotice
            title="插件服务暂时不可用，当前只读。"
            body={loadError}
            tone="warning"
            actions={
              <Button size="xs" variant="ghost" onClick={refresh}>
                重试
              </Button>
            }
          />
        )}
        {operationError}
        {detail ? (
          <content.Details
            key={releaseKey(detail.row.release) + (opened?.logs ? ':logs' : '')}
            entry={detail}
            entries={entries}
            snapshot={snapshot}
            handlers={handlers}
            back={back}
            previous={pages.length > 1}
            preview={!opened}
            split={split}
            showLogs={!!opened?.logs}
            openRelated={openRelated}
            showInstalled={() => setFilter(NO_PLUGIN_LIST_FILTER)}
          />
        ) : (
          <div className="flex flex-col items-start gap-4">
            <Button size="sm" variant="outline" onClick={back}>
              返回
            </Button>
            <p className="text-muted-foreground text-sm">此插件已移除或下架。</p>
          </div>
        )}
      </>
    ) : null;
  return (
    <>
      <MarketFrame embedded={embedded} split={split} panel={panel} body={body} header={header}>
        {embedded && snapshot && <MarketPreferences snapshot={snapshot} ops={ops} embedded />}
        {!panel && operationError}
        <MarketToolbar
          tab={tab}
          onTab={(value) => {
            leavePending();
            setTab(value);
          }}
          sort={browse.sort}
          onSort={(value) => {
            leavePending();
            browse.setSort(value);
          }}
          query={query}
          input={input}
          onQuery={(value) => {
            leavePending();
            search(value);
          }}
          categories={categories}
          updates={updates.length}
          filter={filter}
          sources={sources}
          onFilter={(value) => {
            leavePending();
            setFilter(value);
          }}
          status={
            pendingContent &&
            (contentFailed ? (
              <CatalogNotice
                title="无法打开插件详情或操作窗口"
                body="插件列表仍可使用。"
                tone="warning"
                actions={
                  <>
                    <Button variant="ghost" size="xs" onClick={retry}>
                      重试
                    </Button>
                    <Button variant="ghost" size="xs" onClick={leavePending}>
                      取消
                    </Button>
                  </>
                }
              />
            ) : (
              <div role="status" aria-label="正在打开插件" className="plugin-skeleton-bar pointer-events-none h-0.5 rounded" />
            ))
          }
        >
          {browsing && notices}
          {loadError && !snapshot ? (
            <CatalogNotice
              tone="error"
              title="无法读取已安装的插件"
              body={loadError}
              actions={
                <Button variant="ghost" size="xs" onClick={() => void refreshPlugins()}>
                  重试
                </Button>
              }
            />
          ) : !loading && !count && (narrowed || !browsing || !failedCatalog) ? (
            <>
              <EmptyMarket
                tab={tab}
                query={query.trim()}
                filtered={!!pluginFilterSize(filter)}
                hasCatalogEntries={all.some((e) => e.catalogIds.length > 0)}
                readOnly={stale}
                reset={resetFilters}
                choose={setTab}
                show={show}
              />
            </>
          ) : cardsFailed ? (
            <CatalogNotice
              tone="warning"
              title="无法显示插件列表"
              body="重试会保留搜索和筛选条件。"
              actions={
                <Button variant="ghost" size="xs" onClick={retryCards}>
                  重试
                </Button>
              }
            />
          ) : (
            <MarketResults
              cards={loading ? undefined : cards}
              handlers={handlers}
              browse={browse}
              selected={detail?.pluginKey}
              embedded={embedded}
              updatesOnly={tab === 'updates'}
              updateAll={live && (updates.length || ops.updateProgress) ? () => ops.updateAll(updates) : undefined}
              updateProgress={ops.updateProgress}
            />
          )}
          <p className="sr-only" aria-live="polite">
            {narrowed && !loading && cards ? count + ' 个插件匹配' : ''}
          </p>
        </MarketToolbar>
      </MarketFrame>
      {content && live && mode && <content.MarketDialogs key={mode} ops={ops} snapshot={live} />}
    </>
  );
}
