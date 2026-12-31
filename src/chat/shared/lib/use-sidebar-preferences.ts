import { hostStorageKey } from './remote-window';
import { useMemo, useSyncExternalStore, type SetStateAction } from 'react';

const localChanges = new Map<string, Set<() => void>>();
const inMemory = new Map<string, object>();
type Stored = string | object | null;

function readValue(key: string, fallback: Stored = null): Stored {
  const local = inMemory.get(key);
  if (local) return local;
  try {
    return localStorage.getItem(key);
  } catch {
    return fallback;
  }
}
function decode<T extends object>(raw: Stored, parse: (value: unknown) => T, fallback?: T): T {
  try {
    return parse(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch {
    return fallback ?? parse(null);
  }
}
export function readSidebarPreference<T extends object>(key: string, parse: (value: unknown) => T, fallback?: T): T {
  return decode(readValue(hostStorageKey(key)), parse, fallback);
}

// Keep late completions attached to their original key. A key change must
// return the new snapshot immediately, before effects subscribe to storage.
export function useSidebarPreferences<T extends object>(key: string, parse: (value: unknown) => T) {
  const store = useMemo(() => preferenceStore(hostStorageKey(key), parse), [key, parse]);
  const data = useSyncExternalStore(store.subscribe, store.snapshot);
  return [data, store.update] as const;
}

function preferenceStore<T extends object>(key: string, parse: (value: unknown) => T) {
  let raw = readValue(key);
  let data = decode(raw, parse);
  const snapshot = () => data;
  const subscribe = (notify: () => void) => {
    const refresh = () => {
      const current = readValue(key, raw);
      if (current === raw) return;
      raw = current;
      data = decode(raw, parse, data);
      notify();
    };
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === key) refresh();
    };
    const subscribers = localChanges.get(key) ?? new Set<() => void>();
    subscribers.add(refresh);
    localChanges.set(key, subscribers);
    window.addEventListener('storage', sync);
    refresh();
    return () => {
      window.removeEventListener('storage', sync);
      subscribers.delete(refresh);
      if (!subscribers.size) localChanges.delete(key);
    };
  };
  const update = (patch: SetStateAction<T>) => {
    // Re-read on every action, even if the other window's event is still queued.
    const current = readValue(key, raw);
    const base = current === raw ? data : decode(current, parse, data);
    const next = typeof patch === 'function' ? patch(base) : patch;
    if (next !== base) {
      try {
        localStorage.setItem(key, JSON.stringify(next));
        inMemory.delete(key);
      } catch {
        inMemory.set(key, next);
      }
    }
    if (next !== base || current !== raw) localChanges.get(key)?.forEach((fn) => fn());
    return !inMemory.has(key);
  };
  return { subscribe, snapshot, update };
}
