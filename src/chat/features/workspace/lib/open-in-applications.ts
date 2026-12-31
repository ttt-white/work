import antigravity from '@/chat/icons/antigravity.png';
import cursor from '@/chat/icons/cursor.png';
import devin from '@/chat/icons/devin.png';
import rscode from '@/chat/icons/rscode.png';
import code from '@/chat/icons/vscode.png';
import zed from '@/chat/icons/zed.png';

export const applicationPresets = [
  { id: 'vscode', label: 'VS Code', command: 'code', image: code },
  { id: 'rscode', label: 'RS Code', command: 'rscode', image: rscode },
  { id: 'cursor', label: 'Cursor', command: 'cursor', image: cursor },
  { id: 'zed', label: 'Zed', command: 'zed', image: zed },
  { id: 'devin-desktop', label: 'Devin Desktop', command: 'devin-desktop', image: devin },
  { id: 'antigravity-ide', label: 'Antigravity IDE', command: 'antigravity-ide', image: antigravity },
];

export function presetForCommand(command: string) {
  const match = /^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command.trim());
  const executable = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
  const name = executable
    .split(/[\\/]/)
    .pop()
    ?.toLowerCase()
    .replace(/\.(exe|cmd)$/, '');
  return applicationPresets.find((preset) => preset.command === name);
}

export const iconFormats = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon'];

// Normalize to a small transparent square so files never need to be read again
// when the file menu opens, even after the original image moves or is deleted.
export async function readApplicationIcon(file: File) {
  if (!iconFormats.includes(file.type) || file.size > 2 * 1024 * 1024) {
    throw new Error('请选择不超过 2 MB 的 PNG、JPG、WebP、SVG 或 ICO 图片。');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > 16_777_216) throw new Error();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error();
    const scale = 64 / Math.max(width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, (64 - width * scale) / 2, (64 - height * scale) / 2, width * scale, height * scale);
    return canvas.toDataURL('image/png');
  } catch {
    throw new Error('无法读取图标，请选择有效的图片或缩小图片尺寸。');
  } finally {
    URL.revokeObjectURL(url);
  }
}
