import { Cpu, PanelRight, SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/class-names';
import { brandIcons } from '../appearance/brand-icon';
import { PanelIcon, pluginIcons } from '../appearance/icons';
import { CategoryIcon } from './card-chips';
import { pluginFilterKinds } from './catalog-filter';
import { paintableThemeColorOr as color, type PluginListEntry } from './market';

export function ThemeColorSwatch({ background, accent }: { background: string; accent: string }) {
  return (
    <span
      aria-hidden
      className="border-border grid size-5 place-items-center rounded border"
      style={{ backgroundColor: color(background, 'var(--background)') }}
    >
      <span className="size-2 rounded-full" style={{ backgroundColor: color(accent, 'var(--primary)') }} />
    </span>
  );
}

// Uninstalled releases have display-only summaries. Installed and local
// releases get their icon directly from the verified package manifest.
function panelIcon(entry: PluginListEntry) {
  const { items, listing } = entry.row.release.manifest;
  if (items.some((item) => item.kind === 'panels' && item.icon === 'icon.png')) return 'icon.png';
  const contributions = items.length ? items : listing?.contributes;
  return contributions?.find((item) => item.kind === 'panels' && item.icon && Object.hasOwn(pluginIcons, item.icon))?.icon;
}

function PluginGlyph({ entry }: { entry: PluginListEntry }) {
  const m = entry.row.release.manifest;
  if (m.main || entry.types.includes('worker')) return <Cpu />;
  if (entry.types.includes('panel') || entry.categories.includes('panels')) return <PanelRight />;
  if (entry.types[0] === 'terminal-theme' || entry.categories[0] === 'terminal-themes') return <SquareTerminal />;
  const [kind] = pluginFilterKinds(entry);
  return <CategoryIcon category={kind ?? ''} />;
}

export function PluginMark({
  entry,
  large = false,
  fallback,
}: {
  entry: PluginListEntry;
  large?: boolean;
  fallback?: ReactNode;
}) {
  const icon = panelIcon(entry);
  // Keep covers in the gallery. In a square slot they are only a fallback.
  if (!icon && fallback) return fallback;
  const brand = icon && (icon === 'icon.png' || Object.hasOwn(brandIcons, icon));
  const first = entry.palettes[0];
  const [kind] = pluginFilterKinds(entry);
  const tint = kind === 'editors' ? 'text-status-success' : kind === 'icons' ? 'text-status-warning-text' : 'text-foreground/80';
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center overflow-hidden',
        large ? 'size-20 rounded-xl @max-[26rem]/plugin-detail:size-12' : 'size-9 rounded-md',
        brand ? '[&>svg]:size-full' : [tint, 'bg-current/10 [&>svg]:size-[58%]'],
      )}
      style={
        !brand && first
          ? { backgroundColor: color(first.background, 'var(--muted)'), color: color(first.accent, 'var(--foreground)') }
          : undefined
      }
    >
      {icon ? <PanelIcon name={icon} manifest={entry.row.release.manifest} /> : <PluginGlyph entry={entry} />}
    </span>
  );
}

// Paint a local sample of the supplied colors while the host verifies cover bytes.
export function CoverPreview({ entry, detail = false }: { entry: PluginListEntry; detail?: boolean }) {
  const icon = panelIcon(entry);
  const hint = entry.shortcut || entry.listing?.fileTypes[0];
  return (
    <div
      data-fill={detail}
      aria-hidden
      className="bg-muted text-muted-foreground absolute inset-0 flex items-stretch justify-center overflow-hidden"
    >
      {entry.palettes.length ? (
        entry.palettes.slice(0, 2).map((palette, index) => {
          const accent = color(palette.accent, 'var(--primary)');
          const surface = color(palette.surface, 'var(--secondary)');
          return (
            <div
              key={index}
              className="flex flex-1 items-center justify-center px-[8%]"
              style={{
                backgroundColor: color(palette.background, 'var(--background)'),
                color: color(palette.foreground, 'var(--foreground)'),
              }}
            >
              <div
                className="flex h-[60%] w-full flex-col justify-center gap-[9%] rounded-md px-[11%] shadow-xs ring-1 ring-current/10"
                style={{ backgroundColor: surface }}
              >
                <div className="flex h-[9%] items-center gap-[8%]">
                  <span className="aspect-square h-full rounded-full" style={{ backgroundColor: accent }} />
                  <span className="h-1/2 w-2/5 rounded bg-current opacity-65" />
                </div>
                <span className="h-[5%] w-4/5 rounded bg-current opacity-25" />
                <span className="h-[5%] w-3/5 rounded bg-current opacity-25" />
                <span className="mt-[4%] h-[14%] w-1/3 rounded-sm" style={{ backgroundColor: accent }} />
              </div>
            </div>
          );
        })
      ) : (
        <div className="flex min-w-0 flex-col items-center justify-center gap-2 px-4">
          <span className="bg-background text-foreground border-border/70 grid aspect-square h-[38%] place-items-center rounded-[23%] border shadow-xs [&>svg]:size-1/2">
            {icon ? <PanelIcon name={icon} manifest={entry.row.release.manifest} /> : <PluginGlyph entry={entry} />}
          </span>
          {hint && <span className="max-w-full truncate font-mono text-xs">{hint}</span>}
        </div>
      )}
    </div>
  );
}
