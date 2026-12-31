// Word fading for streaming markdown, ported from Orca's
// comment-markdown-word-fade.ts + CommentMarkdownWords.tsx.

import { SPACELESS_SCRIPT_RANGES } from '@/chat/features/transcript/lib/native-chat-text-reveal';

const UNSPLIT_TAGS = new Set(['a', 'code', 'pre', 'kbd', 'svg', 'math']);

const WORD_PATTERN = new RegExp(`\\s+|[${SPACELESS_SCRIPT_RANGES}]|[^\\s${SPACELESS_SCRIPT_RANGES}]+`, 'gu');

export function markdownWordTokens(value: string): { value: string; offset: number }[] {
  return Array.from(value.matchAll(WORD_PATTERN), (match) => ({
    value: match[0],
    offset: match.index ?? 0,
  }));
}

export type MarkdownFadeHold = { from: number; to: number };

type HastText = { type: 'text'; value: string; position?: { start: { offset?: number }; end: { offset?: number } } };
type HastElement = {
  type: 'element';
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
type HastNode = HastText | HastElement | { type: string; children?: HastNode[]; position?: HastText['position'] };

function textLength(node: HastNode): number {
  if (node.type === 'text') {
    return (node as HastText).value.length;
  }
  if (node.type === 'element') {
    return (node as HastElement).children.reduce((sum, child) => sum + textLength(child), 0);
  }
  return 0;
}

/** Every text node becomes a word group, recording where in its text the fade window starts. */
type WordFade = { from: number; base: number; hold?: MarkdownFadeHold };

function splitWords(
  node: HastElement | { children: HastNode[] },
  fade: WordFade,
  cursor: { at: number },
): void {
  const { from, base, hold } = fade;
  node.children.forEach((child, index) => {
    const start = child.position?.start?.offset;
    const end = child.position?.end?.offset;
    if (child.type === 'text') {
      const text = child as HastText;
      const at = start ?? cursor.at;
      cursor.at = end ?? at + text.value.length;
      const held = hold !== undefined && at < hold.to && at + text.value.length > hold.from;
      const groupFrom = held ? Math.min(from, hold.from) : from;
      const offset = Math.min(text.value.length, Math.max(0, groupFrom - at));
      node.children[index] = {
        type: 'element',
        tagName: 'span',
        properties: {
          dataWordGroup: '',
          dataFadeFrom: offset,
          dataFadeOffset: base + at,
        },
        children: [{ ...text }],
      };
      return;
    }
    if (child.type !== 'element') {
      return;
    }
    const element = child as HastElement;
    cursor.at = start ?? cursor.at;
    if (
      !UNSPLIT_TAGS.has(element.tagName) &&
      !(Array.isArray(element.properties?.['className']) &&
        (element.properties?.['className'] as unknown[]).includes('katex'))
    ) {
      splitWords(element, fade, cursor);
    } else if (end === undefined) {
      cursor.at += textLength(element);
    }
    cursor.at = end ?? cursor.at;
  });
}

export type WordFadeOptions = { from: number; base?: number; hold?: MarkdownFadeHold };

/** Words from block offset `from` on fade in; text before it renders plain, except in groups that
 *  `hold` reaches. Groups record their offsets in the whole content, which starts `base` earlier. */
export function rehypeWordFade(options: WordFadeOptions): (tree: { children: HastNode[] }) => void {
  return (tree) => {
    const fade: WordFade = {
      from: options.from,
      base: options.base ?? 0,
      ...(options.hold ? { hold: options.hold } : {}),
    };
    splitWords(tree, fade, { at: 0 });
  };
}

let selectedRange: Range | null = null;
let rangeWatchers = 0;

function readDocumentRange(): void {
  const selection = document.getSelection();
  selectedRange =
    selection && !selection.isCollapsed && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
}

/** Content offsets of fading word groups a selected range touches in `root`. */
export function selectedFadingWords(root: Element | null): MarkdownFadeHold | undefined {
  const range = selectedRange;
  if (root === null || range?.intersectsNode(root) !== true) {
    return undefined;
  }
  let hold: MarkdownFadeHold | undefined;
  for (const words of root.querySelectorAll<HTMLElement>('[data-word-group]')) {
    if (range.intersectsNode(words)) {
      const from = Number(words.dataset['fadeStart']);
      const to = Number(words.dataset['fadeEnd']);
      if (Number.isFinite(from) && Number.isFinite(to)) {
        hold = { from: Math.min(hold?.from ?? from, from), to: Math.max(hold?.to ?? to, to) };
      }
    }
  }
  return hold;
}

export function watchDocumentRange(): () => void {
  if (rangeWatchers++ === 0) {
    readDocumentRange();
    document.addEventListener('selectionchange', readDocumentRange);
  }
  return () => {
    if (--rangeWatchers === 0) {
      document.removeEventListener('selectionchange', readDocumentRange);
    }
  };
}
