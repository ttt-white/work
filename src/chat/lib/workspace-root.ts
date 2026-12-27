// The native service retains the last confirmed directory even on welcome.
// Never reinterpret that directory as a request to open a new chat.
export type RootState = 'unselected' | 'welcome' | 'workspace';

export function rootState(
  path: string,
  root: { kind: 'split' } | { kind: 'group'; group: { tabs: readonly unknown[]; launcher?: boolean } },
): RootState {
  if (root.kind === 'split' || root.group.tabs.length || root.group.launcher) return 'workspace';
  return path ? 'welcome' : 'unselected';
}

// sessionStorage isolates secondary windows, including a group transfer back
// to the same directory. Store only an empty marker, never chat/terminal data.
const prefix = 'work:empty-workbench:v1:';
export function wasEmptied(key: string) {
  try {
    return window.sessionStorage.getItem(prefix + key) === '1';
  } catch {
    return false;
  }
}
export function rememberEmpty(key: string, empty: boolean) {
  try {
    if (empty) window.sessionStorage.setItem(prefix + key, '1');
    else window.sessionStorage.removeItem(prefix + key);
  } catch {
    // The in-memory workbench still owns its layout if storage is unavailable.
  }
}
