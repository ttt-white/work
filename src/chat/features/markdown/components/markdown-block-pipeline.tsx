import type { Root } from 'mdast';
import React from 'react';
import remend from 'remend';
import Markdown from 'react-markdown';
import { unified, type Processor } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';

import { rehypeWordFade } from '@/chat/features/transcript/lib/word-fade';
import {
  repairStreamingBlock,
  splitMarkdownTopLevelBlocks,
  type HtmlRendersAsText,
  type MarkdownBlock,
  type MarkdownBlockSplit,
} from '@/chat/features/markdown/lib/markdown-top-level-blocks';

type RemarkPlugins = NonNullable<React.ComponentProps<typeof Markdown>['remarkPlugins']>;
type RehypePlugins = NonNullable<React.ComponentProps<typeof Markdown>['rehypePlugins']>;

export const REMARK_PLUGINS: RemarkPlugins = [remarkGfm];

type MemoizedMarkdownProps = React.ComponentProps<typeof Markdown> & {
  /** Source offset in this block where fading words start; none renders plain. */
  fadeFrom?: number | undefined;
  /** The block no longer grows: while it fades it keeps the fade point it first rendered with, so
   *  steps don't re-run its pipeline. Its words finish fading on their own. */
  fadeSettled?: boolean | undefined;
  /** Block offsets of selected fading words, whose groups keep their word elements. */
  fadeHoldFrom?: number | undefined;
  fadeHoldTo?: number | undefined;
  /** Where this block starts in the whole content. */
  fadeBase?: number | undefined;
  block?: MarkdownBlock | undefined;
};

/** Equal props, except that a settled block's moving fade point doesn't count until it renders plain. */
// Runs for every block of a reply on every step, so it compares in place and allocates nothing.
function sameBlockRender(previous: MemoizedMarkdownProps, next: MemoizedMarkdownProps): boolean {
  const before = previous.fadeFrom;
  const after = next.fadeFrom;
  const holdsFade = next.fadeSettled === true && before !== undefined && after !== undefined;
  if (before !== after && !holdsFade) {
    return false;
  }
  const was: Readonly<Record<string, unknown>> = previous;
  const is: Readonly<Record<string, unknown>> = next;
  let count = 0;
  for (const key in was) {
    if (key === 'fadeFrom' || !Object.hasOwn(was, key)) {
      continue;
    }
    count += 1;
    if (!Object.hasOwn(is, key) || !Object.is(was[key], is[key])) {
      return false;
    }
  }
  for (const key in is) {
    if (key !== 'fadeFrom' && Object.hasOwn(is, key)) {
      count -= 1;
    }
  }
  return count === 0;
}

/** One render of the pipeline; memoized so an unchanged block is not parsed again. */
export const MemoizedMarkdown = React.memo(function DeferredMarkdown({
  fadeFrom,
  fadeSettled: _settled,
  fadeHoldFrom,
  fadeHoldTo,
  fadeBase = 0,
  block,
  ...props
}: MemoizedMarkdownProps) {
  const plugins = React.useMemo<RehypePlugins>(
    () => [
      ...(props.rehypePlugins ?? []),
      ...(fadeFrom === undefined
        ? []
        : ([
            [
              rehypeWordFade,
              {
                from: fadeFrom,
                base: fadeBase,
                ...(fadeHoldFrom !== undefined && fadeHoldTo !== undefined
                  ? { hold: { from: fadeHoldFrom, to: fadeHoldTo } }
                  : {}),
              },
            ],
          ] as RehypePlugins)),
    ],
    [props.rehypePlugins, fadeFrom, fadeHoldFrom, fadeHoldTo, fadeBase],
  );
  const parsedPlugins = React.useMemo<RemarkPlugins>(() => {
    if (!block?.tree) {
      return props.remarkPlugins ?? [];
    }
    const tree = block.tree;
    const source = markdownBlockContent(block);
    // Transforms mutate mdast; each render owns a fresh copy of the pristine parse.
    function reuseParsedBlock(this: Processor): void {
      const parse = this.parser;
      if (!parse) {
        return;
      }
      this.parser = (value, file) => (value === source ? structuredClone(tree) : parse(value, file));
    }
    return [...(props.remarkPlugins ?? []), reuseParsedBlock];
  }, [block, props.remarkPlugins]);
  return <Markdown {...props} remarkPlugins={parsedPlugins} rehypePlugins={plugins} />;
}, sameBlockRender);

/** The content as the blocks to render. Cut into blocks from the first time it is growing, and
 *  from then on, so the stream ending does not redraw what is already there. */
export function useMarkdownBlocks(
  content: string,
  growing: boolean,
  plugins: RemarkPlugins,
  rendersAsText?: HtmlRendersAsText,
): { blocks: readonly MarkdownBlock[]; repaired: MarkdownBlock | undefined } {
  const parser = React.useMemo(() => unified().use(remarkParse).use(plugins), [plugins]);
  const blocks = useBlockSplit(content, growing, parser, rendersAsText);
  const last = blocks.at(-1);
  // Keep the authored block for the next split and for fade and fence offsets.
  const repaired = React.useMemo(() => {
    if (!growing || !last) {
      return;
    }
    const text = remend(last.text, { linkMode: 'text-only' });
    if (text === last.text) {
      return;
    }
    const tree = repairStreamingBlock(last, content, text, (part) => parser.parse(part));
    return { ...last, text, tree };
  }, [last, content, growing, parser]);
  return { blocks, repaired };
}

function useBlockSplit(
  content: string,
  growing: boolean,
  parser: { parse(source: string): Root },
  rendersAsText?: HtmlRendersAsText,
): readonly MarkdownBlock[] {
  const [state, setState] = React.useState<{
    parser: typeof parser;
    rendersAsText: HtmlRendersAsText | undefined;
    split: MarkdownBlockSplit;
  } | null>(null);
  // Cuts made while some HTML rendered as text do not hold once it is raw.
  const kept = state?.rendersAsText === rendersAsText ? state : null;
  if (kept && kept.parser !== parser) {
    const split = {
      ...kept.split,
      blocks: kept.split.blocks.map(({ tree: _tree, closedFence: _closedFence, ...block }) => block),
    };
    setState({ parser, rendersAsText, split });
    return split.blocks;
  }
  const previous = kept?.split ?? null;
  if (!growing && kept === null) {
    return [{ start: 0, line: 1, text: content }];
  }
  if (previous?.source === content) {
    return previous.blocks;
  }
  const next = splitMarkdownTopLevelBlocks(
    content,
    previous,
    (source) => parser.parse(source),
    () => true,
    rendersAsText,
  );
  setState({ parser, rendersAsText, split: next });
  return next.blocks;
}

export function markdownBlockContent(block: MarkdownBlock): string {
  return block.text;
}
