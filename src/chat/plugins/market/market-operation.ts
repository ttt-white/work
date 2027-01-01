import { useSyncExternalStore } from 'react';
import type { PluginSnapshot } from '../../../mygo';
import { getPlugins, pluginError, refreshPlugins, subscribePlugins } from '../client';

type State = {
  busyKey: string | null;
  error: string;
  failedKey: string;
  updateProgress: { current: number; total: number } | null;
};
export type MarketOperation = {
  isCurrent: () => boolean;
  update: (patch: Partial<State>) => void;
};
export type RunMarketOperation = (work: (operation: MarketOperation) => Promise<unknown>, key?: string) => void;

// Installation belongs to the window, so navigating between the market,
// settings and other pages keeps one task and one shared busy state.
let state: State = { busyKey: null, error: '', failedKey: '', updateProgress: null };
const listeners = new Set<() => void>();
const read = () => state;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}
export const useMarketOperation = () => useSyncExternalStore(subscribe, read);
export function clearMarketOperationError() {
  if (state.error || state.failedKey) update({ error: '', failedKey: '' });
}
export function runMarketOperation(
  snapshot: PluginSnapshot | null,
  work: (operation: MarketOperation) => Promise<unknown>,
  key = '',
) {
  if (!snapshot || state.busyKey !== null) return;
  let active = true;
  const isCurrent = () => {
    const current = getPlugins();
    active &&=
      !!current &&
      current.project === snapshot.project &&
      current.identity === snapshot.identity &&
      current.epoch === snapshot.epoch;
    return active;
  };
  // Latch disconnects and scope changes even while no market page is mounted.
  // Reconnecting to the same project must not revive an obsolete inspection.
  const unsubscribe = subscribePlugins(isCurrent);
  update({ busyKey: key, error: '', failedKey: '', updateProgress: null });
  void Promise.resolve()
    .then(async () => {
      if (isCurrent())
        await work({
          isCurrent,
          update: (patch) => {
            if (isCurrent()) update(patch);
          },
        });
    })
    .then(() => refreshPlugins())
    .catch((error) => {
      if (isCurrent()) update({ failedKey: key, error: pluginError(error) });
    })
    .finally(() => {
      unsubscribe();
      update({ busyKey: null, updateProgress: null, ...(!isCurrent() && { error: '', failedKey: '' }) });
    });
}
