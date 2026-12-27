import type { Manifest, PluginAppearanceChoice } from '../../mygo.ts';
import { contributionKey } from './model.ts';

// Choose a pack's first compatible variant for the visible appearance. The host
// derives themeMode from validated theme files, never the marketplace preview.
export function themeChoice(manifest: Manifest, selected: Record<string, string>, mode: 'light' | 'dark') {
  const apps = manifest.items.filter((item) => item.kind === 'themes');
  const terminals = manifest.items.filter((item) => item.kind === 'terminalThemes');
  const app = apps.find((item) => item.themeMode === mode) ?? apps[0];
  const targetMode = app?.themeMode ?? mode;
  const terminal =
    terminals.find((item) => item.themeMode === targetMode && item.title === app?.title) ??
    terminals.find((item) => item.themeMode === targetMode) ??
    terminals[0];
  const icon = manifest.items.find((item) => item.kind === 'iconThemes');
  const choices: PluginAppearanceChoice[] = [];
  for (const item of [app, terminal, icon]) {
    if (!item) continue;
    const target = contributionKey(manifest, item),
      expected = selected[item.kind] ?? '';
    if (target !== expected) choices.push({ kind: item.kind, target, expected, hash: manifest.hash });
  }
  const inUse = manifest.items.find(
    (item) =>
      (item.kind === 'themes' || item.kind === 'iconThemes' || (!apps.length && item.kind === 'terminalThemes')) &&
      selected[item.kind] === contributionKey(manifest, item),
  );
  return { choices, label: app?.title || icon?.title || terminal?.title || manifest.name, inUse };
}
