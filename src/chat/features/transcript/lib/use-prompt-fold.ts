import { useId, useLayoutEffect, useRef, useState } from 'react';

// Like transcript reading positions, keep only IDs and only for recently used tabs.
const expandedByTab = new Map<string, Set<string>>();
const PREVIEW_LINES = 8;
const FOCUSABLE = 'a[href],button,input,textarea,select,summary,[tabindex],[contenteditable],pre';

export function usePromptFold(tabId: string, messageId: string, text: string, temporary: boolean, detach: () => void) {
  const bodyId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const [manual, setManual] = useState(() => expandedByTab.get(tabId)?.has(messageId) ?? false);
  const [limit, setLimit] = useState<number>();
  const open = manual || temporary;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const prose = body?.firstElementChild;
    if (!body || !prose) return;
    const disabled = new Set<HTMLElement>();
    const measure = () => {
      const rect = prose.getBoundingClientRect();
      if (!rect.width) return;
      const height = Number.parseFloat(getComputedStyle(prose).lineHeight) * PREVIEW_LINES;
      const folded = rect.height > height + 0.5;
      setLimit(folded ? height : undefined);
      // overflow:clip prevents focus from silently scrolling the clipped box. Leave
      // links in the visible part interactive, including after a font/width change.
      const hidden = new Set<HTMLElement>();
      if (folded && !open) {
        for (const el of prose.querySelectorAll<HTMLElement>(FOCUSABLE)) {
          if (el.inert && !disabled.has(el)) continue;
          const bounds = el.getBoundingClientRect();
          if (bounds.top >= rect.top + height || (bounds.bottom > rect.top + height && el.matches('button, [role=link]')))
            hidden.add(el);
        }
      }
      for (const el of disabled)
        if (!hidden.has(el)) {
          el.inert = false;
          disabled.delete(el);
        }
      for (const el of hidden)
        if (!disabled.has(el)) {
          el.inert = true;
          disabled.add(el);
        }
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(prose);
    const changes = new MutationObserver(measure);
    changes.observe(prose, { childList: true, subtree: true });
    return () => {
      resize.disconnect();
      changes.disconnect();
      for (const el of disabled) el.inert = false;
    };
  }, [text, open]);

  useLayoutEffect(() => {
    if (!returning.current || open) return;
    returning.current = false;
    toggleRef.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [open]);

  const toggle = () => {
    detach();
    returning.current = open;
    const ids = expandedByTab.get(tabId) ?? new Set<string>();
    if (open) ids.delete(messageId);
    else ids.add(messageId);
    expandedByTab.delete(tabId);
    if (ids.size) expandedByTab.set(tabId, ids);
    const oldest = expandedByTab.keys().next().value;
    if (expandedByTab.size > 64 && oldest) expandedByTab.delete(oldest);
    setManual(!open);
  };
  // The last line is under the fade. A highlight there would be almost invisible.
  const searchLimit = limit && !manual ? limit - limit / PREVIEW_LINES : undefined;
  return { bodyId, bodyRef, toggleRef, limit, searchLimit, open, toggle };
}
