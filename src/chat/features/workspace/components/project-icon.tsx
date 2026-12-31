import { useState } from 'react';
import {
  Bot,
  Box,
  Braces,
  Briefcase,
  Building2,
  Code2,
  Cpu,
  Database,
  Folder,
  Gauge,
  Globe,
  Layers,
  Package,
  Palette,
  Rocket,
  Server,
  Shapes,
  Sparkles,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useShellFields } from '@/chat/store';
import { DEFAULT_REPO_BADGE_COLOR, monogramFontScale, softMarkColors, type ProjectMark } from '@/chat/shared/lib/repo-mark';
import type { SidebarProjectMeta } from '@/chat/features/sidebar/lib/sidebar-projects';

export const projectIcons: Record<string, [LucideIcon, string]> = {
  Folder: [Folder, '文件夹'],
  Code2: [Code2, '代码'],
  SquareTerminal: [SquareTerminal, '终端'],
  Bot: [Bot, '智能体'],
  Package: [Package, '包'],
  Database: [Database, '数据库'],
  Globe: [Globe, '网页'],
  Server: [Server, '服务器'],
  Cpu: [Cpu, '计算'],
  Layers: [Layers, '图层'],
  Braces: [Braces, 'API'],
  Rocket: [Rocket, '启动'],
  Wrench: [Wrench, '工具'],
  Briefcase: [Briefcase, '工作'],
  Building2: [Building2, '公司'],
  Palette: [Palette, '设计'],
  Gauge: [Gauge, '性能'],
  Sparkles: [Sparkles, '闪光'],
  Shapes: [Shapes, '形状'],
  Box: [Box, '盒子'],
};
export const iconFor = (name: string | undefined) => (name && Object.hasOwn(projectIcons, name) ? projectIcons[name] : undefined);
export function ProjectBadge({
  meta,
  mark,
  size = 16,
}: {
  meta: SidebarProjectMeta | undefined;
  mark: ProjectMark | undefined;
  size?: number;
}) {
  const { shell } = useShellFields('theme');
  const color = meta?.color && meta.color !== DEFAULT_REPO_BADGE_COLOR ? meta.color : (mark?.color ?? DEFAULT_REPO_BADGE_COLOR);
  const colors = softMarkColors(color, shell.theme);
  const text = meta?.monogram || mark?.monogram || '·';
  const Icon = iconFor(meta?.icon)?.[0];
  const [failed, setFailed] = useState('');
  const image = meta?.image && failed !== meta.image ? meta.image : undefined;
  const letters = !image && !Icon && !meta?.emoji;
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[22%] leading-none font-semibold"
      data-project-badge=""
      style={{
        width: size,
        height: size,
        backgroundColor: letters ? colors.background : undefined,
        color: letters ? colors.foreground : color,
        fontSize: size * (letters ? monogramFontScale(text) : 0.9),
      }}
      aria-hidden
    >
      {image ? (
        <img
          draggable={false}
          alt=""
          className="size-full rounded-[4px] object-contain"
          src={image}
          onError={() => setFailed(image)}
        />
      ) : Icon ? (
        <Icon size={size} strokeWidth={1.8} />
      ) : (
        (meta?.emoji ?? text)
      )}
    </span>
  );
}
