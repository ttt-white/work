import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../ui/button';
import { addedLabel, chartEntries, type usePluginBrowseList } from './browse';
import type { CatalogCardHandlers } from './cards';
import type { PluginListEntry } from './market';
import { MarketCard, type CardProps } from './market-card';
import { MarketSection } from './market-section';

type ResultsProps = {
  cards: typeof import('./lazy-center') | undefined;
  handlers: CatalogCardHandlers;
  grid: PluginListEntry[];
  gridOnly: boolean;
  title: string;
  highlights: PluginListEntry[];
  browse: ReturnType<typeof usePluginBrowseList>;
  notices: ReactNode;
};

function PendingCard({ grid }: { grid?: boolean }) {
  return (
    <li
      aria-hidden
      className="flex min-w-0 flex-col justify-center gap-2 overflow-hidden rounded-lg border border-(--work-divider)"
    >
      {grid && <span className="plugin-skeleton-bar h-16" />}
      <div className="flex items-center gap-3 px-3 py-2">
        {!grid && <span className="plugin-skeleton-bar size-9 shrink-0 rounded-lg" />}
        <div className="flex flex-1 flex-col gap-2">
          <span className="plugin-skeleton-bar h-3 w-1/3 rounded" />
          <span className="plugin-skeleton-bar h-2.5 w-4/5 rounded" />
          <span className="plugin-skeleton-bar h-2.5 w-2/5 rounded" />
        </div>
        <span className="plugin-skeleton-bar h-6 w-16 rounded" />
      </div>
    </li>
  );
}

export function MarketResults({ cards, handlers, grid, gridOnly, title, highlights, browse, notices }: ResultsProps) {
  const { popular, themes, newlyAdded, popularKeys } = chartEntries(highlights, browse.now);
  const collections = [
    { id: 'popular', title: '热门', rows: popular, show: () => browse.seeAll({ highlight: 'popular', popularKeys }) },
    { id: 'themes', title: '热门主题', rows: themes, show: browse.seeThemes },
    { id: 'newest', title: '本周新增', rows: newlyAdded, show: () => browse.seeAll({ highlight: 'new' }) },
  ] as const;
  const render = (props: CardProps) =>
    cards ? (
      <cards.CatalogCard key={props.entry.pluginKey} {...props} handlers={handlers} />
    ) : (
      <MarketCard key={props.entry.pluginKey} {...props} />
    );
  return (
    <div
      className="flex min-w-0 flex-col gap-6"
      {...(!cards && { 'data-plugin-loading': '', role: 'status', 'aria-busy': true, 'aria-label': '正在读取插件目录' })}
    >
      {collections.map(
        ({ id, title, rows, show }) =>
          rows.length > 0 && (
            <MarketSection
              key={id}
              title={title}
              group={id}
              layout={id === 'themes' ? 'grid' : 'compact'}
              tools={
                cards && (
                  <Button variant="ghost-muted" size="xs" aria-label={'查看全部：' + title} onClick={show}>
                    查看全部
                    <ChevronRight data-icon="inline-end" />
                  </Button>
                )
              }
            >
              {rows.map((entry, index) =>
                render({
                  entry,
                  variant: id === 'themes' ? 'cover' : 'compact',
                  rank: id === 'popular' ? index + 1 : undefined,
                  metaDetail: id === 'newest' ? addedLabel(entry, browse.now) : undefined,
                }),
              )}
            </MarketSection>
          ),
      )}
      {(gridOnly || grid.length > 0) && (
        <MarketSection title={title} layout="grid" hideTitle={gridOnly}>
          {grid.length ? (cards ? grid : grid.slice(0, 8)).map((entry) => render({ entry })) : <PendingCard grid />}
        </MarketSection>
      )}
      {!gridOnly &&
        (cards ? (
          <cards.Browse handlers={handlers} browse={browse} notices={notices} />
        ) : (
          (browse.rows.length > 0 || !grid.length) && (
            <MarketSection title={browse.title} layout="compact">
              {browse.rows.length ? (
                browse.rows.slice(0, 8).map((entry) => render({ entry, variant: 'compact' }))
              ) : (
                <PendingCard />
              )}
            </MarketSection>
          )
        ))}
    </div>
  );
}
