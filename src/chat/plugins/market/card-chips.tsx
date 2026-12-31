import { hasReactUI } from '../model';
import {
  Bot,
  Braces,
  Command,
  Eye,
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
import { cn } from '@/lib/class-names';
import type { Manifest } from '../../../mygo';
import { Badge } from '../../ui/badge';
import { pluginCategoryLabel } from './catalog-filter';

const icons: Readonly<Record<string, LucideIcon>> = {
  themes: Palette,
  languages: Braces,
  translations: Languages,
  icons: Shapes,
  editors: FilePenLine,
  previews: Eye,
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

export function PluginStatus({ enabled }: { enabled: boolean }) {
  return (
    <span className="text-muted-foreground inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap">
      <span aria-hidden className={cn('size-1.5 rounded-full', enabled ? 'bg-status-success' : 'bg-muted-foreground/50')} />
      {enabled ? '已启用' : '已禁用'}
    </span>
  );
}

export function PluginAccess({ manifest }: { manifest: Manifest }) {
  if (
    manifest.execution !== 'trusted-native' &&
    manifest.execution !== 'trusted-worker' &&
    !manifest.main &&
    !hasReactUI(manifest)
  )
    return null;
  return (
    <Badge className="plugin-security-chrome bg-secondary text-foreground border-border shrink-0 border whitespace-nowrap">
      完全访问
    </Badge>
  );
}
