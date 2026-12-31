import {
  Activity,
  Bell,
  Blocks,
  Book,
  Bot,
  Box,
  Bug,
  CalendarDays,
  Check,
  CircleAlert,
  Clock,
  Code,
  Database,
  File,
  Folder,
  GitBranch,
  Globe,
  Info,
  Play,
  Plug,
  Puzzle,
  RefreshCw,
  Rocket,
  Settings,
  Star,
  Terminal,
  Zap,
} from 'lucide-react';
import { createElement } from 'react';
import { brandIcons } from './brand-icon';
import { PackageIcon } from './package-icon';
import type { Manifest } from '../../../mygo';

export const PluginsIcon = Blocks;

export const pluginIcons: Readonly<Record<string, typeof Activity>> = {
  ...brandIcons,
  activity: Activity,
  bell: Bell,
  book: Book,
  bot: Bot,
  box: Box,
  bug: Bug,
  calendar: CalendarDays,
  check: Check,
  clock: Clock,
  code: Code,
  database: Database,
  file: File,
  folder: Folder,
  branch: GitBranch,
  globe: Globe,
  info: Info,
  play: Play,
  plug: Plug,
  refresh: RefreshCw,
  rocket: Rocket,
  settings: Settings,
  star: Star,
  terminal: Terminal,
  warning: CircleAlert,
  error: CircleAlert,
  zap: Zap,
};

export function resolvePanelIcon(name: string) {
  return Object.hasOwn(pluginIcons, name) ? pluginIcons[name]! : Puzzle;
}

export function PanelIcon({ name, manifest, className }: { name: string; manifest: Manifest; className?: string | undefined }) {
  if (name === 'icon.png') return createElement(PackageIcon, { manifest, className });
  return createElement(resolvePanelIcon(name), { className });
}
