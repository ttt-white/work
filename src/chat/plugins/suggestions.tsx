import { suggestSearch, usePluginSuggestions } from './suggestion-preferences';
import { useShellActions } from '../store';
import { Button } from '../ui/button';
import { localPlugins, usePlugins } from './client';
import { railTarget } from './model';
export function PluginSuggestion({ path }: { path: string }) {
  const [prefs] = usePluginSuggestions();
  const { snapshot } = usePlugins();
  const actions = useShellActions();
  const lower = path.toLowerCase();
  const ext = lower.match(/\.[^./]+$/)?.[0];
  if (!localPlugins() || !prefs.enabled || !snapshot || !ext) return null;
  const installed = new Set(snapshot.installed.map((p) => p.current.manifest.key));
  const candidate = snapshot.catalogs.some((c) =>
    c.releases.some(
      (r) =>
        !installed.has(r.manifest.key) &&
        !r.manifest.problems.length &&
        r.manifest.listing?.fileTypes.some((t) => t.toLowerCase().replace(/^\.?/, '.') === ext),
    ),
  );
  return candidate ? (
    <Button
      variant="outline"
      size="sm"
      onClick={() => {
        suggestSearch(ext);
        actions.openSettings('plugins', null, railTarget);
      }}
    >
      查找适用于 {ext} 的插件
    </Button>
  ) : null;
}
