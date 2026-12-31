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

// Cached pages keep their live scroll position. Only a new DOM node needs the
// saved offset. In particular, don't reset the scroll when merely unhiding it.
export function usePageScroll(host: RefObject<HTMLElement | null>, page: PageLifecycle | undefined, ready: boolean) {
  const state = useEffectEvent(() => page?.state);
  const visible = useEffectEvent(() => page?.visible);
  useLayoutEffect(() => {
    const node = host.current;
    const memory = state();
    if (!ready || !node || !memory) return;
    const offset = memory.getScroll();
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
        if (!visible() || node.scrollTop) return stop();
        if (node.scrollHeight - node.clientHeight >= offset) {
          node.scrollTo({ top: offset });
          stop();
        }
      });
      observer.observe(root);
      timer = window.setTimeout(stop, 2000);
    } else if (offset) node.scrollTo({ top: offset });
    const save = () => {
      if (visible()) memory.setScroll(node.scrollTop);
    };
    node.addEventListener('scroll', save, { passive: true });
    return () => {
      stop();
      node.removeEventListener('scroll', save);
    };
  }, [ready, host]);
}
