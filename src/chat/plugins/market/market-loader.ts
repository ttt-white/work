import { useEffect, useState } from 'react';
import { cachedModule } from '../../shared/lib/cached-module';

const cards = cachedModule(() => import('./lazy-center'));
const details = cachedModule(() => import('./market-content'));
// Opening a drawer that contains Plugins can warm the small card renderer.
// No images, details or remote content are needed just to show the drawer.
export function preloadMarketCards() {
  void cards.load().catch(() => {});
}
export function preloadMarket() {
  preloadMarketCards();
  void details.load().catch(() => {});
}
function useMarketModule<T>(source: ReturnType<typeof cachedModule<T>>) {
  const [content, setContent] = useState(source.cached);
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState<number>();
  useEffect(() => {
    if (content) return;
    let active = true;
    void source.load().then(
      (module) => {
        if (active) setContent(() => module);
      },
      () => {
        if (active) fail(attempt);
      },
    );
    return () => {
      active = false;
    };
  }, [source, content, attempt]);
  return { content, failed: failed === attempt, retry: () => retry((i) => i + 1) };
}
export const useMarketCards = () => useMarketModule(cards);
export const useMarketContent = () => useMarketModule(details);
