import { getBindings, IS_MAC, shortcutAction, type ShortcutId } from './keyboard-bindings.ts';
export { IS_MAC } from './keyboard-bindings.ts';

export function pluginMarketShortcut(event: KeyboardEvent, mac = IS_MAC) {
  return shortcutAction(event, mac) === 'open-plugins';
}

export function workspaceShortcut(event: KeyboardEvent, mac = IS_MAC) {
  const id = shortcutAction(event, mac);
  return id === 'create' || id === 'previous' || id === 'next' ? id : null;
}

export function workbenchShortcut(event: KeyboardEvent, mac = IS_MAC) {
  const id = shortcutAction(event, mac);
  switch (id) {
    case 'open-settings':
    case 'quick-open':
    case 'new-agent':
    case 'new-tab':
    case 'new-markdown':
    case 'open-markdown':
    case 'close-tab':
    case 'close-editors':
    case 'rename-tab':
    case 'move-tab-left':
    case 'move-tab-right':
    case 'reopen-tab':
    case 'previous-pane':
    case 'next-pane':
    case 'expand-pane':
    case 'split-right':
    case 'split-down':
      return id;
    default:
      return null;
  }
}

// Monaco consumes several workbench keys (including Ctrl+L) before they can bubble.
// Give the app first refusal only in the code input. Monaco's find/replace and rename inputs keep their own keys.
export function listenForWorkbenchKeys(handle: (event: KeyboardEvent) => void) {
  const beforeEditor = (event: KeyboardEvent) => {
    if (!(event.target instanceof Element) || !event.target.matches('.monaco-editor textarea.inputarea')) return;
    const action = shortcutAction(event, IS_MAC, true);
    if (!action || action === 'save') return;
    handle(event);
    if (event.defaultPrevented) event.stopPropagation();
  };
  window.addEventListener('keydown', beforeEditor, true);
  window.addEventListener('keydown', handle);
  return () => {
    window.removeEventListener('keydown', beforeEditor, true);
    window.removeEventListener('keydown', handle);
  };
}

// Check the whole document too. A menu or modal can have focus outside its own DOM tree.
export function shortcutCovered() {
  const layers = document.querySelectorAll(
    'dialog[open], [role="alertdialog"], [role="dialog"], [role="menu"], [role="listbox"][data-state="open"], [data-tab-rename-input], [data-workspace-board], .tab-context-menu, [data-shortcut-recorder-active]',
  );
  // Monaco keeps its find dialog mounted with aria-hidden after Escape. React Activity can also hide a whole page.
  for (const layer of layers) {
    if (!layer.closest('[hidden],[inert],[aria-hidden="true"],[data-state="closed"]') && layer.getClientRects().length) return true;
  }
  return false;
}

export function terminalOwnsShortcut(event: KeyboardEvent, action: ShortcutId) {
  return getBindings().terminalFirst && action !== 'open-settings' && event.target instanceof Element && !!event.target.closest('[data-workbench-shortcut-scope="terminal"], .xterm');
}

/** App-wide tab shortcuts must not steal text editing or commands owned by a terminal. */
export function workbenchShortcutTargetAllows(event: KeyboardEvent, shortcut?: ReturnType<typeof workbenchShortcut>): boolean {
  const target = event.target;
  if (!target || typeof (target as Element).closest !== 'function') return true;
  const element = target as Element;
  if (
    element.closest(
      'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-tab-rename-input]',
    )
  )
    return false;
  if (
    shortcut !== 'open-settings' &&
    element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')
  )
    return false;
  if (shortcut !== 'open-settings' && element.closest('.xterm-helper-textarea, [data-workbench-shortcut-scope="terminal"]'))
    return false;
  return true;
}
