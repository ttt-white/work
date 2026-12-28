import { useEffectEvent, useLayoutEffect } from 'react';

export type PageLifecycle = { visible: boolean; retain: (connected: boolean) => void };

// The page owns the connection while hidden. Only a successful connection can
// be retained, and a stop, failed connection or unmount removes it immediately.
export function usePageRetention(page: PageLifecycle | undefined, connected: boolean) {
  const visible = page?.visible ?? true;
  const retain = useEffectEvent((keep: boolean) => page?.retain(keep));
  useLayoutEffect(() => {
    if (connected && visible) retain(true);
  }, [connected, visible]);
  useLayoutEffect(() => {
    if (!connected) return;
    return () => retain(false);
  }, [connected]);
  return visible;
}
