import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const markdownKey = new PluginKey<DecorationSet>('composerMarkdown');

type LineChar = { pos: number; size: number };
type Line = { text: string; chars: LineChar[] };

const collectLines = (doc: ProseMirrorNode): Line[] => {
  const lines: Line[] = [];
  let current: Line | null = null;
  const flush = () => {
    if (current) {
      lines.push(current);
      current = null;
    }
  };
  doc.descendants((node, pos) => {
    if (node.isBlock) {
      flush();
      if (node.type.name === 'paragraph') {
        current = { text: '', chars: [] };
      }
      return true;
    }
    if (!current) {
      return false;
    }
    if (node.isText) {
      const text = node.text ?? '';
      for (let index = 0; index < text.length; index += 1) {
        current.text += text[index];
        current.chars.push({ pos: pos + index, size: 1 });
      }
    } else if (node.isInline) {
      // A pill separates adjacent Markdown markers and occupies one editor position.
      current.text += node.type.name === 'hardBreak' ? '\n' : '\uFFFC';
      current.chars.push({ pos, size: node.nodeSize });
    }
    return false;
  });
  flush();
  return lines;
};

const inlineDeco = (
  line: Line,
  from: number,
  to: number,
  className: string,
  decorations: Decoration[],
): void => {
  if (from >= to || !className) {
    return;
  }
  const first = line.chars[from];
  const last = line.chars[to - 1];
  if (!first || !last) {
    return;
  }
  decorations.push(
    Decoration.inline(first.pos, last.pos + last.size, {
      class: className,
    }),
  );
};

const inlineRange = (
  line: Line,
  from: number,
  to: number,
  className: string,
  decorations: Decoration[],
  attrs: Record<string, string> = {},
): void => {
  if (from >= to) {
    return;
  }
  const first = line.chars[from];
  const last = line.chars[to - 1];
  if (!first || !last) {
    return;
  }
  decorations.push(
    Decoration.inline(first.pos, last.pos + last.size, {
      class: className,
      ...attrs,
    }),
  );
};

type Range = { from: number; to: number };

const overlaps = (ranges: readonly Range[], from: number, to: number): boolean =>
  ranges.some((range) => from < range.to && to > range.from);

function buildDecorations(doc: ProseMirrorNode, selFrom: number, selTo: number): DecorationSet {
  const lines = collectLines(doc);
  const decorations: Decoration[] = [];
  const touched = (from: number, to: number): boolean =>
    selFrom <= to && selTo >= from;
  let fence: { char: string; lineIndex: number } | null = null;

  lines.forEach((line, lineIndex) => {
    const text = line.text;
    if (line.chars.length === 0) {
      return;
    }
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})\s*([\w.+#-]*)\s*$/.exec(text);
    if (fence) {
      if (fenceMatch && fenceMatch[1]?.[0] === fence.char) {
        inlineRange(
          line,
          0,
          text.length,
          `nc-md-code-line nc-md-code-fence${lineIndex === fence.lineIndex + 1 ? ' nc-md-code-first nc-md-code-last' : ' nc-md-code-last'}`,
          decorations,
        );
        fence = null;
        return;
      }
      const next = lines[lineIndex + 1];
      const closesNext = next
        ? new RegExp(`^\\s{0,3}${fence.char === '`' ? '`{3,}' : '~{3,}'}\\s*$`).test(next.text)
        : true;
      inlineRange(
        line,
        0,
        text.length,
        `nc-md-code-line${lineIndex === fence.lineIndex + 1 ? ' nc-md-code-first' : ''}${closesNext ? ' nc-md-code-last' : ''}`,
        decorations,
      );
      return;
    }
    if (fenceMatch) {
      const info = fenceMatch[2] ?? '';
      const attrs: Record<string, string> = info ? { 'data-language': info } : {};
      inlineRange(
        line,
        0,
        text.length,
        'nc-md-code-line nc-md-code-fence nc-md-code-first',
        decorations,
        attrs,
      );
      fence = { char: fenceMatch[1]![0]!, lineIndex };
      return;
    }

    // Horizontal rule
    const rule = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.exec(text);
    if (rule) {
      inlineRange(
        line,
        0,
        text.length,
        `nc-md-rule${touched(line.chars[0]!.pos, line.chars.at(-1)!.pos + 1) ? ' nc-md-revealed' : ''}`,
        decorations,
      );
      return;
    }

    // Heading
    const heading = /^(#{1,6})(\s+)/.exec(text);
    if (heading) {
      const markerEnd = heading[0].length;
      const level = Math.min(3, heading[1]!.length);
      const markerFrom = line.chars[0]!.pos;
      const markerTo = line.chars[markerEnd - 1]!.pos + 1;
      inlineRange(
        line,
        0,
        markerEnd,
        `nc-md-hidden${touched(markerFrom, markerTo) ? ' nc-md-revealed' : ''}`,
        decorations,
      );
      if (markerEnd < text.length) {
        inlineRange(line, markerEnd, text.length, `nc-md-h${level}`, decorations);
      }
      return;
    }

    // Blockquote
    const quote = /^\s{0,3}(>\s?)/.exec(text);
    if (quote) {
      const markerEnd = quote[0].length;
      inlineRange(
        line,
        markerEnd,
        text.length,
        'nc-md-quote',
        decorations,
      );
      inlineRange(
        line,
        0,
        markerEnd,
        `nc-md-hidden${touched(line.chars[0]!.pos, line.chars[markerEnd - 1]!.pos + 1) ? ' nc-md-revealed' : ''}`,
        decorations,
      );
      return;
    }

    // Task item
    const task = /^(\s*)([-*+])\s(\[[ xX]\])\s/.exec(text);
    if (task) {
      const markerEnd = task[0].length;
      const markerFrom = line.chars[0]!.pos;
      const markerTo = line.chars[markerEnd - 1]!.pos + 1;
      const checked = task[3]!.toLowerCase() === '[x]';
      inlineRange(
        line,
        task[1]!.length,
        markerEnd - 1,
        `nc-md-task${checked ? ' nc-md-task-checked' : ''}${touched(markerFrom, markerTo) ? ' nc-md-revealed' : ''}`,
        decorations,
      );
      if (markerEnd < text.length) {
        inlineDeco(line, markerEnd, text.length, '', decorations);
      }
      return;
    }

    // Bullet item
    const bullet = /^(\s*)([-*+])\s/.exec(text);
    if (bullet) {
      const markerFrom = line.chars[0]!.pos;
      const markerTo = line.chars[bullet[0].length - 2]!.pos + 1;
      inlineRange(
        line,
        bullet[1]!.length,
        bullet[0].length - 1,
        `nc-md-bullet${touched(markerFrom, markerTo) ? ' nc-md-revealed' : ''}`,
        decorations,
      );
    }

    // Inline spans: code first, then emphasis markers outside code spans.
    const codeRanges: Range[] = [];
    const codePattern = /(`+)([^`]+?)\1/g;
    let codeMatch: RegExpExecArray | null;
    while ((codeMatch = codePattern.exec(text)) !== null) {
      const start = codeMatch.index;
      const full = codeMatch[0];
      const ticks = codeMatch[1]!.length;
      const innerFrom = start + ticks;
      const innerTo = start + full.length - ticks;
      const fromPos = line.chars[start]!.pos;
      const toPos = line.chars[start + full.length - 1]!.pos + 1;
      const revealed = touched(fromPos, toPos);
      codeRanges.push({ from: start, to: start + full.length });
      inlineRange(
        line,
        start,
        start + ticks,
        `nc-md-code-open${revealed ? ' nc-md-revealed' : ''}`,
        decorations,
      );
      inlineRange(line, innerFrom, innerTo, 'nc-md-code', decorations);
      inlineRange(
        line,
        innerTo,
        start + full.length,
        `nc-md-code-close${revealed ? ' nc-md-revealed' : ''}`,
        decorations,
      );
    }

    const outsideCode = (from: number, to: number): boolean => !overlaps(codeRanges, from, to);

    const markerDeco = (
      start: number,
      markerLength: number,
      innerFrom: number,
      innerTo: number,
      innerClass: string,
    ): void => {
      if (!outsideCode(start, innerTo + markerLength)) {
        return;
      }
      const markerFrom = line.chars[start]!.pos;
      const markerTo = line.chars[start + markerLength - 1]!.pos + 1;
      const endMarkerFrom = line.chars[innerTo]!.pos;
      const endMarkerTo = line.chars[innerTo + markerLength - 1]!.pos + 1;
      inlineRange(
        line,
        start,
        start + markerLength,
        `nc-md-hidden${touched(markerFrom, markerTo) ? ' nc-md-revealed' : ''}`,
        decorations,
      );
      inlineRange(line, innerFrom, innerTo, innerClass, decorations);
      inlineRange(
        line,
        innerTo,
        innerTo + markerLength,
        `nc-md-hidden${touched(endMarkerFrom, endMarkerTo) ? ' nc-md-revealed' : ''}`,
        decorations,
      );
    };

    const strongPattern = /(\*\*|__)(?=\S)([^\n]*?\S)\1/g;
    let match: RegExpExecArray | null;
    while ((match = strongPattern.exec(text)) !== null) {
      const start = match.index;
      const marker = match[1]!.length;
      const innerFrom = start + marker;
      const innerTo = innerFrom + match[2]!.length;
      if (outsideCode(start, innerTo + marker)) {
        markerDeco(start, marker, innerFrom, innerTo, 'nc-md-strong');
      }
    }

    const strikePattern = /~~(?=\S)([^\n]*?\S)~~/g;
    while ((match = strikePattern.exec(text)) !== null) {
      const start = match.index;
      const innerFrom = start + 2;
      const innerTo = innerFrom + match[1]!.length;
      if (outsideCode(start, innerTo + 2)) {
        markerDeco(start, 2, innerFrom, innerTo, 'nc-md-strike');
      }
    }

    const emPattern = /(^|[^*_\w])([*_])(?=\S)([^*_\n]*?\S)\2/g;
    while ((match = emPattern.exec(text)) !== null) {
      const start = match.index + match[1]!.length;
      const innerFrom = start + 1;
      const innerTo = innerFrom + match[3]!.length;
      if (outsideCode(start, innerTo + 1)) {
        markerDeco(start, 1, innerFrom, innerTo, 'nc-md-em');
      }
    }
  });

  return DecorationSet.create(doc, decorations);
}

export const ComposerMarkdown = Extension.create({
  name: 'composerMarkdown',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: markdownKey,
        props: {
          decorations(state) {
            return buildDecorations(state.doc, state.selection.from, state.selection.to);
          },
        },
      }),
    ];
  },
});
