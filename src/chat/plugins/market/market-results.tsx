import { Loader2 } from 'lucide-react';
import { Button } from '../../ui/button';
import type { usePluginBrowseList } from './browse';
import type { CatalogCardHandlers } from './cards';
import type { PluginListEntry } from './market';
import { MarketCard, PendingMarketCard } from './market-card';
import { MarketSection } from './market-section';

type ResultsProps = {
  cards: typeof import('./lazy-center') | undefined;
  handlers: CatalogCardHandlers;
  browse: ReturnType<typeof usePluginBrowseList>;
  selected: string | undefined;
  embedded: boolean;
  updatesOnly: boolean;
  updateAll: (() => void) | undefined;
  updateProgress: { current: number; total: number } | null;
};

export function MarketResults({
  cards,
  handlers,
  browse,
  selected,
  embedded,
  updatesOnly,
  updateAll,
  updateProgress,
}: ResultsProps) {
  const { installed, rows, shown, expand } = browse;
  function renderList(entries: PluginListEntry[], title: string) {
    return (
      <ul aria-label={title} className="min-w-0 list-none">
        {cards ? (
          entries.map((entry) => (
            <cards.CatalogCard
              key={entry.pluginKey}
              entry={entry}
              handlers={handlers}
              embedded={embedded}
              selected={selected === entry.pluginKey}
            />
          ))
        ) : entries.length ? (
          entries.slice(0, 8).map((entry) => <MarketCard key={entry.pluginKey} entry={entry} embedded={embedded} />)
        ) : (
          <PendingMarketCard embedded={embedded} />
        )}
      </ul>
    );
  }
  const title = updatesOnly ? '可更新' : '已安装';
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      {...(!cards && { 'data-plugin-loading': '', role: 'status', 'aria-busy': true, 'aria-label': '正在读取插件目录' })}
    >
      {(installed.length > 0 || (!cards && !rows.length)) && (
        <MarketSection
          title={title}
          group="installed"
          count={installed.length}
          open={browse.installedOpen}
          onOpenChange={(open) => expand('installed', open)}
          tools={
            updateAll && (
              <Button size="xs" variant="ghost-muted" onClick={updateAll} disabled={handlers.busy} aria-busy={!!updateProgress}>
                {updateProgress && <Loader2 className="animate-spin" />}
                {updateProgress ? `正在更新 ${updateProgress.current}/${updateProgress.total}` : '全部更新'}
              </Button>
            )
          }
        >
          {renderList(installed, title)}
        </MarketSection>
      )}
      {rows.length > 0 && (
        <MarketSection
          title="插件市场"
          group="browse"
          count={rows.length}
          open={browse.browseOpen}
          onOpenChange={(open) => expand('browse', open)}
        >
          {renderList(rows.slice(0, shown), '插件市场')}
          {cards && <cards.LoadMore browse={browse} />}
        </MarketSection>
      )}
    </div>
  );
}
