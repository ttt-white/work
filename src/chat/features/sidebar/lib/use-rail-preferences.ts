import { readRail } from './rail-layout';
import { useSidebarPreferences } from '../../../shared/lib/use-sidebar-preferences';
export function useRailPreferences() {
  return useSidebarPreferences('work:app-rail', readRail);
}
