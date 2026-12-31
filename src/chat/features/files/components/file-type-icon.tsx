import { Folder, FolderOpen } from 'lucide-react';
import { createElement, useState, type CSSProperties } from 'react';
import { cn } from '@/lib/class-names';
import { usePluginAppearance } from '../../../plugins/appearance/appearance';
import { iconURL, usesTextColor } from '../../../plugins/appearance/file-icons';
import { workspaceFileIcon } from '../lib/workspace-file-icon';

type Props = {
  path: string;
  directory?: boolean;
  open?: boolean;
  className: string;
  style?: CSSProperties;
};

export function FileTypeIcon({ path, directory, open, className, style }: Props) {
  const { icons } = usePluginAppearance();
  const [broken, setBroken] = useState<string>();
  const src = iconURL(icons, path, directory, open);
  if (!icons || !src || src === broken) {
    const icon = directory ? (open ? FolderOpen : Folder) : workspaceFileIcon(path);
    return createElement(icon, { 'aria-hidden': true, className, style });
  }
  if (usesTextColor(icons, src)) {
    const maskImage = 'url("' + src + '")';
    return (
      <span
        aria-hidden="true"
        data-plugin-icon="monochrome"
        className={cn('inline-block bg-current mask-contain mask-center mask-no-repeat', className)}
        style={{ ...style, maskImage, WebkitMaskImage: maskImage }}
      />
    );
  }
  return (
    <img
      alt=""
      data-plugin-icon="color"
      draggable={false}
      className={className}
      style={style}
      src={src}
      onError={() => setBroken(src)}
    />
  );
}
