import { useEffectEvent, useLayoutEffect, type RefObject } from 'react';
import { trackPage } from './page-assets';
import type { PageState } from './page-memory';

export type PageLifecycle = {
  instance?: string | undefined;
  scope?: import('../../../mygo').PluginRef | undefined;
  route?: import('../../../../packages/plugin-sdk/src/sdk').JSONValue | undefined;
  state: PageState;
  visible: boolean;
  retain: (connected: boolean) => void;
};

// The page owns the connection while hidden. Only a successful connection can
// be retained, and a stop, failed connection or unmount removes it immediately.
export function usePageRetention(page: PageLifecycle | undefined, connected: boolean) {
  const visible = page?.visible ?? true;
  const key = page?.state.key;
  useLayoutEffect(() => (key ? trackPage(key) : undefined), [key]);
  const retain = useEffectEvent((keep: boolean) => page?.retain(keep));
  useLayoutEffect(() => {
    if (connected && visible) retain(true);
  }, [connected, visible, key]);
  useLayoutEffect(() => {
    if (!connected) return;
    return () => retain(false);
  }, [connected]);
  return visible;
}

// WebKit can reset a retained scroll container when its parent uses display:none.
// Restore only a lost offset; other engines can preserve the live position.
export function usePageScroll(host: RefObject<HTMLElement | null>, page: PageLifecycle | undefined, ready: boolean) {
  const state = useEffectEvent(() => page?.state);
  const visible = page?.visible;
  useLayoutEffect(() => {
    const node = host.current;
    const memory = state();
    if (!ready || !visible || !node || !memory) return;
    const offset = node.scrollTop ? 0 : memory.getScroll();
    const root = offset && node.shadowRoot?.querySelector('[data-work-react-root]');
    let observer: ResizeObserver | undefined;
    let timer: number | undefined;
    function stop() {
      clearTimeout(timer);
      observer?.disconnect();
    }
    // Suspense content may be shorter than the original scroll position.
    if (offset && root && node.scrollHeight - node.clientHeight < offset) {
      observer = new ResizeObserver(() => {
        if (node.scrollTop) return stop();
        if (node.scrollHeight - node.clientHeight >= offset) {
          node.scrollTo({ top: offset });
          stop();
        }
      });
      observer.observe(root);
      timer = window.setTimeout(stop, 2000);
    } else if (offset) node.scrollTo({ top: offset });
    const save = () => {
      if (node.clientHeight) memory.setScroll(node.scrollTop);
    };
    node.addEventListener('scroll', save, { passive: true });
    return () => {
      stop();
      node.removeEventListener('scroll', save);
    };
  }, [ready, host, visible]);
}
