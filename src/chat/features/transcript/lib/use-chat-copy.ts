import { useEffect, useRef, useState } from 'react';
import { useShellActions } from '@/chat/store';

/** Keep the existing Windows line endings and size limit for code, including the context menu. */
export function toCodeClipboardText(text: string) {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) && text.length <= 256 * 1024
    ? text.replace(/\r?\n/g, '\r\n')
    : text;
}

export async function copyChatText(text: string, notify: (message: string) => void) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    notify('复制失败，请选中文本手动复制');
    return false;
  }
}

export function useChatCopy() {
  const { notifyToast } = useShellActions();
  const [copied, setCopied] = useState(false);
  const request = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      request.current++;
      window.clearTimeout(timer.current);
    },
    [],
  );
  const copy = async (text: string) => {
    const current = ++request.current;
    const success = await copyChatText(text, notifyToast);
    if (request.current !== current) return;
    window.clearTimeout(timer.current);
    setCopied(success);
    if (success) timer.current = window.setTimeout(() => setCopied(false), 1500);
  };
  return { copied, copy };
}
