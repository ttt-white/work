import { useSidebarPreferences } from '../../../shared/lib/use-sidebar-preferences';

function sourceControlOrder(value: unknown) {
  return {
    stagedFirst:
      value === true || (typeof value === 'object' && value !== null && 'stagedFirst' in value && value.stagedFirst === true),
  };
}
export function useSourceControlOrder() {
  return useSidebarPreferences('work-changes-staged-first', sourceControlOrder);
}

function comparePolicy(value: unknown) {
  return {
    compareUpstream: !!value && typeof value === 'object' && 'compareUpstream' in value && value.compareUpstream === true,
  };
}
export function useComparePolicy() {
  return useSidebarPreferences('work.source-control.compare', comparePolicy);
}
export function baseSetting(value: unknown) {
  return { base: value && typeof value === 'object' && 'base' in value && typeof value.base === 'string' ? value.base : '' };
}
export const basePreferenceKey = (path: string) => 'work.source-control.base:' + path;
export function useSavedBase(path: string) {
  return useSidebarPreferences(basePreferenceKey(path), baseSetting);
}

function githubPrompt(value: unknown) {
  return { visible: !!value && typeof value === 'object' && 'visible' in value && value.visible === true };
}
export function useGitHubPrompt() {
  return useSidebarPreferences('work.source-control.github-prompt', githubPrompt);
}

function githubVisibility(value: unknown) {
  const mode = value && typeof value === 'object' && 'mode' in value ? value.mode : undefined;
  return { mode: mode === 'show' || mode === 'hide' ? mode : 'inherit' };
}

// Use the repository root so every worktree and window gets the same setting.
export function useGitHubBar(path: string, connected: boolean) {
  const [prompt] = useGitHubPrompt();
  const [{ mode }, set] = useSidebarPreferences('work.source-control.github:' + path, githubVisibility);
  const inherited = !connected && prompt.visible;
  return { mode, inherited, visible: mode === 'inherit' ? inherited : mode === 'show', set };
}
