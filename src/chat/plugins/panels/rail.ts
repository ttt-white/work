import { useSidebarPreferences } from '../../shared/lib/use-sidebar-preferences';
import { localPlugins, usePlugins } from '../client';
import { leftSidebarPanels, rightSidebarPanels } from '../model';

function hiddenEntries(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id.startsWith('panel:')) : [];
}

export function useRailPanels(side: 'left' | 'right' = 'left') {
  const { snapshot } = usePlugins();
  const [hidden, update] = useSidebarPreferences(
    side === 'left' ? 'work:app-rail:hidden-panels' : 'work:activity-bar:hidden-panels',
    hiddenEntries,
  );
  const panels = !localPlugins() ? [] : side === 'left' ? leftSidebarPanels(snapshot) : rightSidebarPanels(snapshot);
  const visible = panels.filter(({ id }) => !hidden.includes(id));
  const toggle = (id: string) => update((prev) => (prev.includes(id) ? prev.filter((key) => key !== id) : [...prev, id]));
  return { panels, visible, hidden, toggle };
}
