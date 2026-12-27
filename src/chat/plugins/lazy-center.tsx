import { ArrowLeft, ChevronDown } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react';
import { Button } from '../ui/button';
import { SelectField } from '../ui/select';
import { scrollingAncestor, type PluginCatalogSort, type usePluginBrowseList } from './browse';
import { CatalogCard, type CatalogCardHandlers } from './cards';
import { MarketSection } from './market-section';

export { CatalogCard };
const sorts: Record<PluginCatalogSort, string> = { popular: '安装最多', newest: '最新', name: '名称' };

export function Browse({
  browse,
  handlers,
  notices,
}: {
  browse: ReturnType<typeof usePluginBrowseList>;
  handlers: CatalogCardHandlers;
  notices: ReactNode;
}) {
  const { rows, shown, ref, listKey, singleLocal, highlight } = browse;
  const more = useRef<HTMLButtonElement>(null);
  const remaining = rows.length - shown;
  const append = useEffectEvent(browse.loadMore);
  useEffect(() => {
    const button = more.current;
    if (!button || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && button.isConnected) append();
      },
      { root: scrollingAncestor(button), rootMargin: '400px 0px' },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, [listKey, remaining]);
  if (!rows.length && !highlight) return notices;
  return (
    <div ref={ref} className="min-w-0">
      <MarketSection
        title={browse.title}
        group="browse"
        layout="compact"
        leading={
          highlight && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                browse.showEverything();
                requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('[role=combobox]')?.focus());
              }}
            >
              <ArrowLeft data-icon="inline-start" />
              所有插件
            </Button>
          )
        }
        hint={!singleLocal && rows.length.toLocaleString('zh-CN')}
        tools={
          !singleLocal && (
            <SelectField
              label="插件排序"
              size="xs"
              className="w-auto"
              options={sorts}
              value={browse.sort}
              change={(key) => {
                if (Object.hasOwn(sorts, key)) browse.setSort(key as PluginCatalogSort);
              }}
            />
          )
        }
        notice={notices}
      >
        {rows.slice(0, shown).map((entry) => (
          <CatalogCard key={entry.pluginKey} entry={entry} variant="compact" handlers={handlers} />
        ))}
      </MarketSection>
      {remaining > 0 && (
        <Button
          ref={more}
          className="mt-3 w-full"
          variant="outline"
          size="sm"
          onClick={() => {
            browse.loadMore();
            requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLElement>('[data-plugin-row-name]')[shown]?.focus());
          }}
        >
          显示更多 · 还剩 {remaining.toLocaleString('zh-CN')} 个<ChevronDown data-icon="inline-end" />
        </Button>
      )}
    </div>
  );
}
