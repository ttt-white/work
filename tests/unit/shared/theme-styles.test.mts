import assert from 'node:assert/strict';
import test from 'node:test';
import { THEME_STYLES } from '../../../src/chat/features/settings/lib/theme-styles.ts';

function luminance(hex: string) {
  const channel = (start: number) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return channel(1) * 0.2126 + channel(3) * 0.7152 + channel(5) * 0.0722;
}

function contrast(foreground: string, background: string) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('全部风格的深浅配色在正文、侧边栏和按钮上具有足够文字对比度', () => {
  for (const theme of THEME_STYLES) {
    for (const mode of ['light', 'dark'] as const) {
      const colors = theme[mode];
      for (const background of [colors.background, colors.surface, colors.sidebar]) {
        for (const foreground of [colors.foreground, colors.muted]) {
          assert(contrast(foreground, background) >= 4.5, `${theme.id}/${mode}: ${foreground} on ${background}`);
        }
      }
      assert(contrast(colors.onAccent, colors.accent) >= 4.5, `${theme.id}/${mode}: button text`);
    }
  }
});
