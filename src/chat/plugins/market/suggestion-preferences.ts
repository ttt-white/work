import { useSidebarPreferences } from '../../shared/lib/use-sidebar-preferences';
function read(raw: unknown) {
  return { enabled: (raw as { enabled?: boolean } | null)?.enabled !== false };
}
export const usePluginSuggestions = () => useSidebarPreferences('work:plugin-suggestions', read);
let requested = '';
export function suggestedPluginSearch() {
  return requested;
}
export function clearSuggestion() {
  requested = '';
}
export function suggestSearch(extension: string) {
  requested = extension;
}
