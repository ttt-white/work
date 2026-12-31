import { useMemo, type CSSProperties } from 'react';
import { DEFAULT_CHAT_FONT_SIZE, useShellFields } from '@/chat/store';

export function useChatAppearance() {
  const { shell } = useShellFields('chatAppearance');
  const { fontSize, width } = shell.chatAppearance;
  const appearanceStyle = useMemo(() => {
    const uiFontSize = fontSize === DEFAULT_CHAT_FONT_SIZE ? 14 : Math.max(12, Math.min(20, fontSize));
    const lineHeightPx = Math.round(fontSize * 1.46);
    const codeFontSize = Math.max(10, fontSize - 1);
    const maxWidth = width === 'full' ? '100%' : width === 'wide' ? '60rem' : '46rem';
    return {
      '--chat-font-size': `${fontSize}px`,
      '--chat-ui-font-size': `${uiFontSize}px`,
      '--chat-line-height': `${lineHeightPx}px`,
      '--chat-prose-line-height': `${lineHeightPx}px`,
      '--chat-code-font-size': `${codeFontSize}px`,
      '--chat-content-max-width': maxWidth,
    } as CSSProperties;
  }, [fontSize, width]);
  return { width, appearanceStyle };
}
