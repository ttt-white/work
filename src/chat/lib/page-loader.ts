// Share the pending request and the resolved module across entry points. A
// failed preload must not prevent a later click or shortcut from trying again.
export function cachedModule<T>(load: () => Promise<T>) {
  let cached: T | undefined;
  let pending: Promise<T> | undefined;
  return {
    get cached() {
      return cached;
    },
    load() {
      return (pending ??= load().then(
        (module) => {
          cached = module;
          return module;
        },
        (error) => {
          pending = undefined;
          throw error;
        },
      ));
    },
  };
}

export const settingsPage = cachedModule(() => import('../components/settings-page'));
export const pluginCenterPage = cachedModule(() => import('../plugins/center'));
