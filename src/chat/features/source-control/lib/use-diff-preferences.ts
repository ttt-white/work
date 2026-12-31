import { useCallback } from 'react';
import { useSidebarPreferences } from '../../../shared/lib/use-sidebar-preferences';
export type DiffPreferences = { split: boolean; wrap: boolean; whitespace: boolean; tree: boolean };
function parse(value: unknown): DiffPreferences {
  const saved = value as Partial<DiffPreferences> | null;
  return {
    tree: saved?.tree === true,
    split: saved?.split === true,
    wrap: saved?.wrap === true,
    whitespace: saved?.whitespace === true,
  };
}
export function useDiffPreferences() {
  const [options, update] = useSidebarPreferences('work-git-diff-preferences', parse);
  const toggle = useCallback(
    (key: keyof DiffPreferences, value?: boolean) => {
      update((current) => ({ ...current, [key]: value ?? !current[key] }));
    },
    [update],
  );
  return [options, toggle] as const;
}
