import type { PluginCatalogType, PluginListEntry } from './market.ts';

export type CatalogTab = 'all' | 'installed' | 'available' | 'updates';
export type PluginListFilter = { categories: ReadonlySet<string>; sourceIds: ReadonlySet<string> };
export const NO_PLUGIN_LIST_FILTER: PluginListFilter = { categories: new Set(), sourceIds: new Set() };

// Work accepts both older catalog tags and manifest contribution types. A catalog
// tag describes functionality only and cannot establish the publisher's identity.
const groups = [
  ['themes', '主题', 'app-themes', 'terminal-themes'],
  ['languages', '语言', 'syntax', 'syntaxes'],
  ['translations', '翻译', 'language-packs', 'localization', 'i18n', 'interface-language'],
  ['icons', '图标', 'icon-themes'],
  ['editors', '编辑器', 'file-viewers'],
  ['previews', '文件预览', 'file-previews', 'preview-providers'],
  ['commands', '命令和面板', 'keybindings', 'panels', 'leftSidebar'],
  ['machines', '远程/虚拟机', 'vm-recipes', 'recipes'],
  ['games', '游戏'],
] as const;
const byTag = new Map<string, string>();
const labels = new Map<string, string>([
  ['agents', '智能体'],
  ['integrations', '集成'],
]);
const order = new Map<string, number>();
for (const [index, [key, label, ...aliases]] of groups.entries()) {
  order.set(key, index);
  labels.set(key, label);
  for (const tag of aliases) byTag.set(tag, key);
}
const byType: Record<PluginCatalogType, string> = {
  'app-theme': 'themes',
  'terminal-theme': 'themes',
  'icon-theme': 'icons',
  syntax: 'languages',
  'interface-language': 'translations',
  instructions: 'commands',
  panel: 'commands',
  page: 'commands',
  worker: 'commands',
  editor: 'editors',
  preview: 'previews',
};

export function pluginCategoryLabel(tag: string) {
  const key = byTag.get(tag) ?? tag;
  return (
    labels.get(key) ??
    key
      .split('.')
      .at(-1)!
      .split(/[-_]+/)
      .map((word) => word.slice(0, 1).toUpperCase() + word.slice(1))
      .join(' ')
  );
}

export function pluginFilterKinds(entry: Pick<PluginListEntry, 'categories' | 'types'>) {
  const result = new Set<string>();
  for (const tag of entry.categories) {
    if (tag && tag !== 'official') result.add(byTag.get(tag) ?? tag);
  }
  if (!result.size) for (const type of entry.types) result.add(byType[type]);
  return result;
}

export function catalogCategories(entries: readonly PluginListEntry[]) {
  const keys = new Set<string>();
  for (const entry of entries) for (const key of pluginFilterKinds(entry)) keys.add(key);
  const rank = (key: string) => order.get(key) ?? order.size;
  return [...keys].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function matchesPluginFilter(entry: PluginListEntry, { categories, sourceIds }: PluginListFilter) {
  if (sourceIds.size && !entry.catalogIds.some((id) => sourceIds.has(id))) return false;
  if (!categories.size) return true;
  for (const key of pluginFilterKinds(entry)) if (categories.has(key)) return true;
  return false;
}

export const pluginFilterSize = (filter: PluginListFilter) => filter.categories.size + filter.sourceIds.size;

// Preserve the identities of unchanged sets so a catalog refresh does not reset paging or focus.
export function reconcilePluginFilter(
  filter: PluginListFilter,
  availableCategories: readonly string[],
  sources: readonly { url: string }[],
) {
  if (!pluginFilterSize(filter)) return filter;
  const retain = (selected: ReadonlySet<string>, available: readonly string[]) => {
    if (!selected.size) return selected;
    const next = new Set(available.filter((key) => selected.has(key)));
    return next.size === selected.size ? selected : next;
  };
  const categories = retain(filter.categories, availableCategories);
  const sourceIds = retain(
    filter.sourceIds,
    sources.map((source) => source.url),
  );
  return categories === filter.categories && sourceIds === filter.sourceIds ? filter : { categories, sourceIds };
}
