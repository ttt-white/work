import { useSyncExternalStore } from 'react';

// A workbench has one modal editor. Flush it even when a plugin has not yet
// sent a debounced change. Keep its file contents out of the shared store.
type Guard = () => Promise<boolean>;
let current: Guard | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const read = () => current;
export function usePluginDocumentOpen() {
  return useSyncExternalStore(subscribe, read) !== undefined;
}
export function protectPluginDocument(guard: Guard) {
  current = guard;
  listeners.forEach((fn) => fn());
  return () => {
    if (current === guard) {
      current = undefined;
      listeners.forEach((fn) => fn());
    }
  };
}
export function requestDocumentClose() {
  return current?.();
}
