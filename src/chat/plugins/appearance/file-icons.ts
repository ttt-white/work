type Index = Record<string, string>;
export type IconTheme = {
  files: Index;
  icons: Index;
  fileNames: Index | null;
  fileExtensions: Index | null;
  folderNames: Index | null;
  folderNamesExpanded: Index | null;
};

function own(map: Index | null, key: string) {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

// Match Orca's file-type-icons priority, including compound extensions and
// the generic open folder before a named, closed folder.
export function iconURL(theme: IconTheme | undefined, path: string, directory = false, expanded = false) {
  if (!theme) return;
  const name =
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .at(-1)
      ?.toLowerCase() ?? '';
  let icon: string | undefined;
  if (directory) {
    if (expanded) icon = own(theme.folderNamesExpanded, name) ?? own(theme.icons, 'folder-open');
    icon ??= own(theme.folderNames, name) ?? own(theme.icons, 'folder');
  } else {
    if (!name) return;
    icon = own(theme.fileNames, name);
    for (let dot = name.indexOf('.'); dot >= 0 && !icon; dot = name.indexOf('.', dot + 1)) {
      icon = own(theme.fileExtensions, name.slice(dot + 1));
    }
    icon ??= own(theme.icons, 'file');
  }
  return icon && own(theme.files, icon);
}

// Image documents cannot inherit the surrounding text color. Inspect paint
// declarations once per asset, without inserting any plugin markup into the DOM.
const masks = new WeakMap<IconTheme, Map<string, boolean>>();
export function usesTextColor(theme: IconTheme, src: string) {
  const prefix = 'data:image/svg+xml;base64,';
  if (!src.startsWith(prefix)) return false;
  let cache = masks.get(theme);
  if (!cache) masks.set(theme, (cache = new Map()));
  const cached = cache.get(src);
  if (cached !== undefined) return cached;
  let current = false;
  let svg: string;
  try {
    svg = atob(src.slice(prefix.length));
  } catch {
    cache.set(src, false);
    return false;
  }
  for (const match of svg.matchAll(/(?:^|[\s;{"'])(?:fill|stroke|stop-color|color)\s*(?:=\s*["']|:)\s*([^;}"']+)/gi)) {
    const paint = match[1]?.trim().toLowerCase();
    if (paint === 'none') continue;
    current = paint === 'currentcolor';
    if (!current) break;
  }
  cache.set(src, current);
  return current;
}
