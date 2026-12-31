export type FileLinkClickBehavior = 'actions' | 'open' | 'none';

const STORAGE_KEY = 'work-file-link-preferences';

export function getFileLinkClickBehavior(): FileLinkClickBehavior {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (value && typeof value === 'object') {
      const behavior = (value as Record<string, unknown>)['clickBehavior'];
      if (behavior === 'open' || behavior === 'none' || behavior === 'actions') return behavior;
    }
  } catch {
    // Use the actions popover when preferences cannot be read.
  }
  return 'actions';
}

export function setFileLinkClickBehavior(clickBehavior: FileLinkClickBehavior): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ clickBehavior }));
  } catch {
    // The next launch will use the default if the WebView denies storage.
  }
}
