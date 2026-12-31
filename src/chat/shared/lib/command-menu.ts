// Native menu clicks are commands, independent of the person's key bindings.
// Keep IDs aligned with the workbench entries in the macOS application menu.
export const nativeMenuCommands = [
  'open-settings',
  'open-shortcuts',
  'new-agent',
  'new-tab',
  'new-markdown',
  'open-markdown',
  'quick-open',
  'save',
  'close-tab',
  'close-editors',
  'show-workspaces',
  'toggle-left',
  'toggle-right',
  'show-files',
  'show-search',
  'show-search-panel',
  'show-changes',
  'show-history',
  'create',
  'previous',
  'next',
  'workspace-board',
  'split-right',
  'split-down',
  'previous-pane',
  'next-pane',
  'expand-pane',
] as const;

export type NativeMenuCommand = (typeof nativeMenuCommands)[number];
const commands = new Set<string>(nativeMenuCommands);
export function nativeMenuCommand(value: string): NativeMenuCommand | null {
  return commands.has(value) ? (value as NativeMenuCommand) : null;
}
