import {
  Bot,
  Braces,
  Command,
  FilePenLine,
  Gamepad2,
  Languages,
  Palette,
  Plug,
  Puzzle,
  Server,
  Shapes,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '../ui/badge';
import { pluginCategoryLabel, pluginFilterKinds } from './catalog-filter';
import { catalogSourceLabel, type PluginListEntry } from './market';

const icons: Readonly<Record<string, LucideIcon>> = {
  themes: Palette,
  languages: Braces,
  translations: Languages,
  icons: Shapes,
  editors: FilePenLine,
  commands: Command,
  machines: Server,
  games: Gamepad2,
  agents: Bot,
  integrations: Plug,
};
export function CategoryIcon({ category }: { category: string }) {
  const Icon = Object.hasOwn(icons, category) ? icons[category]! : Puzzle;
  return <Icon aria-hidden />;
}

export function CategoryBadge({ category }: { category: string }) {
  return (
    <Badge>
      <CategoryIcon category={category} />
      {pluginCategoryLabel(category)}
    </Badge>
  );
}

export function PluginChips({ entry, variant = 'source' }: { entry: PluginListEntry; variant?: 'source' | 'compact' | 'cover' }) {
  const { source, manifest } = entry.row.release;
  const [category] = pluginFilterKinds(entry);
  const label =
    source.kind === 'catalog'
      ? catalogSourceLabel(entry.catalogName, source.catalog)
      : source.kind === 'development'
        ? '开发 · 未验证'
        : source.kind === 'builtin'
          ? entry.installed
            ? '内置'
            : ''
          : '未验证';
  return (
    <>
      {variant === 'cover' && category && <CategoryBadge category={category} />}
      {variant !== 'source' && (manifest.execution === 'trusted-worker' || manifest.main) && (
        <Badge className="plugin-security-chrome bg-secondary text-foreground border-border border">完全访问</Badge>
      )}
      {label && (
        <Badge className="plugin-security-chrome bg-secondary text-secondary-foreground border-border border">{label}</Badge>
      )}
    </>
  );
}
