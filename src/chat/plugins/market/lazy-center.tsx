import { ChevronDown } from 'lucide-react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { Button } from '../../ui/button';
import { scrollingAncestor, type usePluginBrowseList } from './browse';

export { CatalogCard } from './cards';

export function LoadMore({ browse }: { browse: ReturnType<typeof usePluginBrowseList> }) {
  const { rows, shown, listKey } = browse;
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
  if (remaining <= 0) return null;
  return (
    <Button
      ref={more}
      className="mt-3 w-full"
      variant="ghost-muted"
      size="sm"
      onClick={(event) => {
        const list = event.currentTarget.previousElementSibling;
        browse.loadMore();
        requestAnimationFrame(() => list?.querySelectorAll<HTMLElement>('[data-plugin-row-name]')[shown]?.focus());
      }}
    >
      显示更多 · 还剩 {remaining.toLocaleString('zh-CN')} 个<ChevronDown data-icon="inline-end" />
    </Button>
  );
}
