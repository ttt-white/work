// The display model keeps host-verified releases separate from catalog summaries.
import type { CatalogListing, PluginCatalog, PluginSnapshot, Release } from '../../../mygo.ts';
import { pluginKinds, pluginRows, releaseKey, sourceName, type PluginRow } from '../model.ts';
import { pluginCategoryLabel, pluginFilterKinds } from './catalog-filter.ts';
export type PluginCatalogType =
  | 'app-theme'
  | 'terminal-theme'
  | 'icon-theme'
  | 'syntax'
  | 'instructions'
  | 'panel'
  | 'page'
  | 'editor'
  | 'preview'
  | 'worker'
  | 'interface-language';
export type PluginAuthor = { publisher: string; catalog: string | null; provenance: 'catalog' | 'manifest' | 'git' | 'unknown' };
export type CatalogSource = { id: string; name: string };
export type HostImage = {
  release: Release;
  checked: number;
  index: number;
  url: string;
  alt: string;
  caption?: string | undefined;
};
export type PluginHostImages = { cover: HostImage | undefined; screenshots: HostImage[] };
export type PluginListEntry = {
  row: PluginRow;
  pluginKey: string;
  installed: PluginRow['install'];
  name: string;
  description: string;
  publisher: string;
  categories: string[];
  types: PluginCatalogType[];
  catalogIds: string[];
  catalogName: string;
  catalogOrder: number;
  listing: CatalogListing | undefined;
  installCount: number | null;
  images: PluginHostImages;
  palettes: CatalogListing['themePreview'];
  shortcut: string | null;
  addedAt: number | null;
};
const types: Record<string, PluginCatalogType> = {
  themes: 'app-theme',
  terminalThemes: 'terminal-theme',
  iconThemes: 'icon-theme',
  syntaxes: 'syntax',
  languagePacks: 'interface-language',
  commands: 'instructions',
  keybindings: 'instructions',
  chat: 'instructions',
  panels: 'panel',
  leftSidebar: 'page',
  customEditors: 'editor',
  previewProviders: 'preview',
  worker: 'worker',
  vmRecipes: 'instructions',
};
const countFormatter = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
export const formatInstallCount = (count: number) => countFormatter.format(count).toLowerCase();
export const pluginInstallCountLabel = (count: number) => formatInstallCount(count) + ' 次安装';
export function paintableThemeColorOr(color: string, fallback: string) {
  // Only paint color literals from catalog metadata, never CSS resources or expressions.
  return typeof color === 'string' &&
    /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|oklch)\([\d. ,%/+-]+\))$/i.test(color)
    ? color
    : fallback;
}
function imagesFor(release: Release, checked: number): PluginHostImages {
  const m = release.manifest;
  const images = m.images.map((image, index) => ({
    release,
    index,
    checked,
    url: image.sha256 || releaseKey(release) + '/' + image.path,
    alt: image.alt,
    caption: image.caption,
  }));
  const cover = m.hasCover ? images[0] : undefined;
  return {
    cover,
    screenshots: images.filter((img, n) => img.url !== cover?.url && images.findIndex((i) => i.url === img.url) === n),
  };
}
export function catalogName(c: PluginCatalog) {
  return c.releases[0]?.manifest.listing?.name || c.url;
}
export const catalogSources = (snapshot: PluginSnapshot): CatalogSource[] =>
  snapshot.catalogs.map((source) => ({ id: source.url, name: catalogName(source) }));
// Include the repository owner, even when a directory chooses a familiar name.
export function catalogSourceLabel(name: string, url: string) {
  try {
    const { hostname, pathname } = new URL(url);
    const owners = pathname.split('/').filter(Boolean).slice(0, -1);
    if (!hostname || !owners.length) return name;
    const owner = [hostname, ...owners].join('/').toLowerCase();
    return name && name !== url ? name + ' · ' + owner : owner;
  } catch {
    return name;
  }
}
export function entryMatches(entry: PluginListEntry, search: string) {
  const m = entry.row.release.manifest;
  const text = [
    entry.name,
    entry.description,
    entry.publisher,
    entry.pluginKey,
    m.name,
    m.description,
    entry.row.release.source.kind === 'git' ? entry.row.release.source.url : '',
    entry.catalogName,
    ...entry.categories,
    ...[...pluginFilterKinds(entry)].map(pluginCategoryLabel),
    ...m.kinds.map((k) => pluginKinds[k] ?? k),
    ...m.tasks.flatMap((t) => [t.slash, t.title]),
    ...m.items.flatMap((item) => [item.title, item.leftSidebarTitle]),
    ...m.items.flatMap((item) => (item.kind === 'previewProviders' ? item.extensions : [])),
    ...(entry.listing?.fileTypes ?? []).map((t) => (t.startsWith('.') ? t : '.' + t)),
    ...(entry.listing?.contributes.map((c) => c.name) ?? []),
  ]
    .join(' ')
    .normalize('NFC')
    .toLowerCase();
  return search
    .trim()
    .normalize('NFC')
    .toLowerCase()
    .split(/\s+/)
    .every((term) => text.includes(term));
}
export function marketEntries(snapshot: PluginSnapshot, sourceIds: ReadonlySet<string> = new Set()): PluginListEntry[] {
  const catalogs = new Map(snapshot.catalogs.map((c) => [c.url, c]));
  const rank = new Map<Release, number>();
  // Keep the catalog's presentation data even when pluginRows has deduplicated
  // an identical installation. Never use a listing as the executable manifest.
  const byKey = new Map<string, Release[]>();
  for (const catalog of snapshot.catalogs)
    for (const release of catalog.releases) {
      if (release.source.kind !== 'catalog' || release.source.catalog !== catalog.url) continue;
      const key = release.manifest.key;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key)!.push(release);
      rank.set(release, rank.size);
    }
  const entries: PluginListEntry[] = [];
  for (const base of pluginRows(snapshot)) {
    const releases = [base.release, ...base.alternatives];
    // Previously installed themes can still use art from an explicitly added catalog.
    const offers = byKey.get(base.release.manifest.key) ?? [];
    const candidates = offers.filter((r) => !sourceIds.size || sourceIds.has(r.source.catalog));
    if (sourceIds.size && !candidates.length) continue;
    const sameSource = candidates.filter((r) => r.source.catalog === base.release.source.catalog);
    const selected =
      sameSource.find((r) => r === base.release || releaseKey(r) === releaseKey(base.release)) ??
      sameSource.find((r) => r.manifest.hash === base.release.manifest.hash) ??
      sameSource[0] ??
      (sourceIds.size ? candidates[0] : undefined);
    const row: PluginRow =
      selected && base.release.source.catalog !== selected.source.catalog
        ? {
            release: selected,
            alternatives: releases.filter((r) => r !== selected),
            ...(base.install && { otherInstall: base.install }),
          }
        : base;
    const { release, install } = row;
    const { manifest: m, source: s } = release;
    const display = selected ?? release;
    const listing = display.manifest.hash === m.hash ? display.manifest.listing : undefined;
    const catalog = catalogs.get(display.source.catalog);
    const publisher = m.key.split('.')[0] ?? '';
    const images = imagesFor(release, catalog?.checked ?? 0),
      fallback = listing && display !== release ? imagesFor(display, catalog?.checked ?? 0) : images;
    const categories =
      listing?.categories.filter((c) => c !== 'official').map((c) => (c === 'interface-language' ? 'translations' : c)) ?? [];
    if (!categories.length && m.kinds.includes('vmRecipes')) categories.push('machines');
    entries.push({
      row,
      installed: install,
      pluginKey: m.key,
      publisher,
      name: m.name,
      description: m.description,
      catalogName: catalog ? catalogName(catalog) : sourceName(s),
      catalogIds: [...new Set(offers.map((r) => r.source.catalog))],
      listing,
      catalogOrder: rank.get(display) ?? Number.MAX_SAFE_INTEGER,
      installCount: catalog?.counts?.[m.key] ?? null,
      addedAt: listing?.addedAt || null,
      categories,
      types: [...new Set(m.kinds.flatMap((k) => (Object.hasOwn(types, k) ? [types[k]!] : [])))],
      palettes: listing?.themePreview ?? [],
      shortcut:
        listing?.contributes.find((c) => c.kind === 'keybindings')?.name ??
        m.items.find((c) => c.kind === 'keybindings')?.key ??
        null,
      images: {
        cover: images.cover ?? fallback.cover,
        screenshots: images.screenshots.length ? images.screenshots : fallback.screenshots,
      },
    });
  }
  const names = new Set<string>(),
    duplicates = new Set<string>();
  for (const entry of entries) {
    if (names.has(entry.name)) duplicates.add(entry.name);
    names.add(entry.name);
  }
  for (const entry of entries) if (duplicates.has(entry.name)) entry.name += ' (' + entry.publisher + ')';
  return entries;
}
