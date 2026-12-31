import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useCallback, useState } from 'react';
import { PluginService, type PluginSnapshot } from '../../../mygo';
import { pluginError, usePlugins } from '../client';
import { contributionKey, contributions } from '../model';
import { builtinThemePalette, themeMaterial, type ThemeStyle } from '../../features/settings/lib/theme-styles';
import { observeTransparency } from '../../shared/lib/transparency';
import { observeControlReflection } from '../../shared/lib/control-reflection';
import type { Theme } from '../../store';
import type { IconTheme } from './file-icons';
import type { ITheme } from '@xterm/xterm';

export type Palette = {
  base: Theme;
  tokens: Record<string, string>;
  tokenColors?: Array<{ scope: string[] | string; settings?: { foreground?: string; fontStyle?: string } }>;
};
// Translate only known, passive destinations. Never rewrite arbitrary DOM,
// command labels, confirmation prompts, user documents or plugin pages.
const navigation = {
  workspaces: '工作区',
  activity: '活动',
  files: '文件',
  recent: '最近',
  workspaceSearch: '搜索会话和工作区',
  history: '智能体会话历史',
  changes: '源代码控制',
  search: '搜索',
  pluginFeatures: '插件功能',
};
type LanguagePack = { locale: string; messages: Partial<typeof navigation> };
type Appearance = {
  navigation?: typeof navigation;
  theme?: Palette | undefined;
  liquid?: boolean;
  icons?: IconTheme | undefined;
  font?: string | undefined;
  terminal?: { colors: ITheme; mode: 'dark' | 'light'; name: string; clear: () => void } | undefined;
};
export const AppearanceContext = createContext<Appearance>({});
export const usePluginAppearance = () => useContext(AppearanceContext);
export const useNavigationLabels = () => usePluginAppearance().navigation ?? navigation;

function useAsset<T>(snapshot: PluginSnapshot | null, kind: string, notify: (text: string) => void) {
  const selected = contributions(snapshot, kind).find(
    ({ item, manifest }) => contributionKey(manifest, item) === snapshot?.selected[kind],
  );
  const key = selected?.manifest.key,
    hash = selected?.manifest.hash,
    id = selected?.item.id;
  const [loaded, load] = useState<{ hash: string; id: string; value: T }>();
  useEffect(() => {
    if (!key || !hash || !id) return;
    const ctrl = new AbortController();
    void PluginService.asset
      .with({ signal: ctrl.signal })(key, hash, kind, id)
      .then((raw) => {
        if (!ctrl.signal.aborted) load({ hash, id, value: JSON.parse(raw) as T });
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) notify('插件资源读取失败 · ' + pluginError(e));
      });
    return () => ctrl.abort();
  }, [key, hash, kind, id, notify]);
  return { selected, asset: loaded && hash === loaded.hash && id === loaded.id ? loaded.value : undefined };
}
function useFont(snapshot: PluginSnapshot | null, notify: (text: string) => void) {
  const { asset, selected } = useAsset<string[]>(snapshot, 'fonts', notify);
  const [ready, mark] = useState('');
  const family = selected
    ? 'WorkPlugin-' + selected.manifest.hash.slice(-14) + '-' + selected.item.faces.length + '-' + selected.item.family
    : '';
  const faces = JSON.stringify(selected?.item.faces ?? []);
  useEffect(() => {
    if (!asset || !family) return;
    let disposed = false;
    const styles = JSON.parse(faces) as { weight: string; style: string }[];
    const fonts: FontFace[] = [];
    async function register() {
      for (const [index, data] of asset!.entries()) {
        const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
        const face = new FontFace(family, bytes, {
          weight: styles[index]?.weight || 'normal',
          style: styles[index]?.style || 'normal',
        });
        await face.load();
        if (disposed) return;
        fonts.push(face);
      }
      for (const font of fonts) document.fonts.add(font);
      mark(family);
    }
    void register().catch((e) => {
      if (!disposed) notify('字体加载失败 · ' + pluginError(e));
    });
    return () => {
      disposed = true;
      for (const font of fonts) document.fonts.delete(font);
    };
  }, [asset, family, faces, notify]);
  return family && family === ready ? '"' + family + '", monospace' : undefined;
}
export function usePluginResources(
  theme: Theme,
  base: (t: Theme | null) => void,
  notify: (text: string) => void,
  style: ThemeStyle,
  transparencyEffects: boolean = true,
): Appearance {
  const { snapshot } = usePlugins();
  const { asset: palette, selected: selectedTheme } = useAsset<Palette>(snapshot, 'themes', notify);
  const builtin = useMemo(() => builtinThemePalette(style, theme), [style, theme]);
  const { asset: icons } = useAsset<IconTheme>(snapshot, 'iconThemes', notify);
  const { asset: language } = useAsset<LanguagePack>(snapshot, 'languagePacks', notify);
  const { asset: terminal, selected } = useAsset<{ terminal: ITheme; mode: 'dark' | 'light' }>(
    snapshot,
    'terminalThemes',
    notify,
  );
  const font = useFont(snapshot, notify);
  useLayoutEffect(() => {
    base(palette?.base ?? null);
  }, [palette, base]);
  const active: Palette | undefined = palette?.base === theme ? palette : selectedTheme ? undefined : builtin;
  const material = selectedTheme ? 'none' : themeMaterial(style);
  const [opaque, setOpaque] = useState(() => matchMedia('(prefers-reduced-transparency: reduce)').matches);
  useLayoutEffect(() => observeTransparency(setOpaque), []);
  const liquid = material === 'liquid' && transparencyEffects && !opaque;
  useEffect(() => (liquid ? observeControlReflection() : undefined), [liquid]);
  useLayoutEffect(() => {
    const undo: Array<() => void> = [];
    // Floating portals live outside the application scope, so both roots need
    // the same material and accessibility state. Plugin themes own their look.
    for (const node of [document.documentElement, ...document.querySelectorAll<HTMLElement>('.app-layout')]) {
      const attributes = {
        'data-work-material': material === 'none' ? null : material,
        'data-work-transparency': transparencyEffects ? null : 'reduced',
      };
      for (const [name, value] of Object.entries(attributes)) {
        const prev = node.getAttribute(name);
        if (value) node.setAttribute(name, value);
        else node.removeAttribute(name);
        undo.push(() => {
          if (prev === null) node.removeAttribute(name);
          else node.setAttribute(name, prev);
        });
      }
    }
    return () => undo.forEach((fn) => fn());
  }, [material, transparencyEffects]);
  useLayoutEffect(() => {
    if (!active && !font) return;
    const tokens = { ...active?.tokens };
    if (active) {
      tokens['--panel-surface'] = tokens['--card'] ?? tokens['--background'] ?? 'var(--background)';
      tokens['--floating-surface'] = tokens['--popover'] ?? 'var(--popover)';
      tokens['--card-foreground'] ??= tokens['--foreground'] ?? 'var(--foreground)';
    }
    if (font) tokens['--font-mono'] = font;
    const undo: Array<() => void> = [];
    for (const node of [document.documentElement, ...document.querySelectorAll<HTMLElement>('.app-layout')]) {
      for (const [name, value] of Object.entries(tokens)) {
        const prev = node.style.getPropertyValue(name);
        node.style.setProperty(name, value);
        undo.push(() => {
          if (prev) node.style.setProperty(name, prev);
          else node.style.removeProperty(name);
        });
      }
    }
    return () => undo.forEach((fn) => fn());
  }, [active, font]);
  const clear = useCallback(() => {
    if (selected)
      void PluginService.select(selected.manifest.key, selected.manifest.hash, 'terminalThemes', '').catch((e) =>
        notify(pluginError(e)),
      );
  }, [selected, notify]);
  return useMemo(
    () => ({
      theme: active,
      navigation: language ? { ...navigation, ...language.messages } : navigation,
      liquid,
      icons,
      font,
      terminal:
        terminal && selected ? { colors: terminal.terminal, mode: terminal.mode, name: selected.item.title, clear } : undefined,
    }),
    [active, liquid, icons, language, font, terminal, selected, clear],
  );
}
