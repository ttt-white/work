import { usePluginSuggestions } from './suggestion-preferences';
import { Button } from '../../ui/button';
import { localPlugins, requestPlugin, usePlugins } from '../client';
import { filePluginSuggestion } from '../model';
export function PluginSuggestion({ path }: { path: string }) {
  const [prefs] = usePluginSuggestions();
  const { snapshot } = usePlugins();
  if (!localPlugins() || !prefs.enabled || !snapshot) return null;
  const suggestion = filePluginSuggestion(snapshot, path);
  if (!suggestion) return null;
  const { status, search } = suggestion;
  return (
    <Button variant="outline" size="sm" onClick={() => requestPlugin({ kind: 'market', search })}>
      {status === 'disabled' ? '管理文件预览插件' : '查找适用于 ' + search + ' 的插件'}
    </Button>
  );
}
