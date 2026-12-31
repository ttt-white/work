import { applicationPresets, presetForCommand } from '@/chat/features/workspace/lib/open-in-applications';
import { cn } from '@/lib/class-names';
import type { OpenInApplication } from '@/mygo';
import { AppWindow, Braces, Globe, SquareTerminal } from 'lucide-react';

export const applicationSymbols = [
  { id: 'terminal', label: '终端', Icon: SquareTerminal },
  { id: 'braces', label: '代码', Icon: Braces },
  { id: 'browser', label: '浏览器', Icon: Globe },
];

export function ApplicationIcon({ command, icon, size = 14 }: Pick<OpenInApplication, 'command' | 'icon'> & { size?: number }) {
  const preset = icon ? applicationPresets.find((p) => p.id === icon) : presetForCommand(command);
  const image = icon?.startsWith('data:image/png;base64,') ? icon : preset?.image;
  const Icon = applicationSymbols.find((symbol) => symbol.id === icon)?.Icon ?? AppWindow;
  return image ? (
    <img
      className={cn('shrink-0 rounded-[2px] object-contain', preset?.id === 'zed' && 'dark:invert')}
      src={image}
      width={size}
      height={size}
      alt=""
      aria-hidden
      draggable={false}
    />
  ) : (
    <Icon size={size} aria-hidden />
  );
}
