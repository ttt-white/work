import Image from '@tiptap/extension-image';
import { Node as TiptapNode, type JSONContent, getSchema, decodeHtmlEntities } from '@tiptap/core';
import { Details, DetailsSummary, DetailsContent } from '@tiptap/extension-details';
import { Placeholder } from '@tiptap/extensions/placeholder';
import { markdownParts } from './markdown-source.ts';
import { isList, listDelimiter, MarkdownListError, originalPositions, printList, separateList } from './markdown-lists.ts';
import { MarkdownManager } from '@tiptap/markdown';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import StarterKit from '@tiptap/starter-kit';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { unified } from 'unified';
import type { Nodes, Root, RootContent, Blockquote, List } from 'mdast';
import type { NoteRange } from '../../source-control/lib/review-notes.ts';

// Raw HTML and definitions must survive a neighbouring rich
// edit verbatim. Never mount document-supplied HTML in the desktop WebView.
const literal = TiptapNode.create({
  name: 'markdownLiteral',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  renderHTML: () => ['pre', { 'data-markdown-literal': '' }, 0],
  renderMarkdown: (node) => node.content?.map((n) => n.text).join('') ?? '',
});
const details = Details.extend({
  priority: 1000,
  addAttributes() {
    return { ...this.parent?.(), plain: { default: false, rendered: false }, variant: { default: null, rendered: false } };
  },
  addKeyboardShortcuts() {
    const defaults = this.parent?.();
    return {
      ...defaults,
      Enter: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        const parent = $from.depth > 1 ? $from.node(-1) : null;
        if (empty && $from.parent.type.name === 'detailsSummary' && parent?.type.name === 'details' && parent.attrs['open']) {
          return editor.commands.setTextSelection($from.after() + 2);
        }
        return defaults?.['Enter']?.({ editor }) ?? false;
      },
    };
  },
  renderMarkdown(node, helper) {
    const summary = decodeHtmlEntities(helper.renderChildren(node.content?.[0]?.content ?? [], ''))
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
    const body = helper.renderChildren(node.content?.[1]?.content ?? [], '\n\n').trim();
    const variant = node.attrs?.['variant'];
    const style = typeof variant === 'string' && /^heading-[1-5]$/.test(variant) ? ' data-orca-toggle="' + variant + '"' : '';
    const attributes = (node.attrs?.['plain'] ? '' : ' class="orca-details"') + style + (node.attrs?.['open'] ? ' open' : '');
    return '<details' + attributes + '>\n<summary>' + summary + '</summary>\n\n' + body + '\n\n</details>';
  },
}).configure({
  persist: true,
  openWithoutDelay: true,
  renderToggleButton({ element, isOpen }) {
    element.setAttribute('aria-label', isOpen ? '折叠小节' : '展开小节');
    element.setAttribute('aria-expanded', String(isOpen));
    element.className =
      'text-muted-foreground hover:bg-accent absolute left-0 top-0 flex size-6 items-center justify-center rounded';
    element.textContent = isOpen ? '⌄' : '›';
  },
});
export const richImage = Image.configure({ inline: true, allowBase64: false });
export const richExtensions = [
  StarterKit.configure({
    trailingNode: false,
    underline: false,
    link: { openOnClick: false, autolink: false, linkOnPaste: false },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit,
  details,
  DetailsSummary.extend({ content: 'inline*' }),
  DetailsContent,
  Placeholder.configure({
    placeholder: ({ node }) => (node.type.name === 'detailsSummary' ? '文本' : ''),
    showOnlyCurrent: false,
    includeChildren: true,
  }),
  literal,
  richImage,
];
const schema = getSchema(richExtensions);
const serializer = new MarkdownManager({ extensions: richExtensions });
const parser = unified().use(remarkParse).use(remarkGfm);
const rawKinds = new Set(['html', 'definition', 'footnoteDefinition', 'footnoteReference', 'imageReference', 'linkReference']);
function requiresLiteral(node: Nodes): boolean {
  return rawKinds.has(node.type) || ('children' in node && node.children.some(requiresLiteral));
}
function rawBlock(text: string): JSONContent {
  return { type: 'markdownLiteral', ...(text ? { content: [{ type: 'text', text }] } : {}) };
}
function convert(text: string, raw: boolean): JSONContent {
  if (!raw)
    try {
      const parsed = serializer.parse(text).content;
      if (parsed?.length === 1 && parsed[0]) {
        const first = parsed[0];
        const block = first.type === 'image' ? { type: 'paragraph', content: parsed } : first;
        const node = schema.nodeFromJSON(block);
        node.check();
        if (node.isBlock) return block;
      }
    } catch {
      /* Preserve an unsupported block as editable source. */
    }
  return rawBlock(text);
}
// A <details> element can span several remark blocks. Only the structures
// supported by the editor are editable. Other HTML stays inert and verbatim.
function readDetails(html: string) {
  const matched = /^<details\b([^<>]*)>\s*<summary\s*>([\s\S]*?)<\/summary>\s*([\s\S]*?)\s*<\/details\s*>$/i.exec(html);
  if (!matched) return null;
  const attrs = matched[1] ?? '';
  if (
    attrs
      .replace(/\s+open(?:\s*=\s*(?:""|''|"open"|'open'|open))?(?=\s|$)/gi, '')
      .replace(/\s+class\s*=\s*(?:"orca-details"|'orca-details'|orca-details)(?=\s|$)/g, '')
      .replace(/\s+data-orca-toggle\s*=\s*(?:"heading-[1-5]"|'heading-[1-5]'|heading-[1-5])(?=\s|$)/gi, '')
      .trim()
  )
    return null;
  const title = matched[2]?.trim() ?? '';
  if (/<\/?[A-Za-z][^>]*>/.test(title)) return null;
  const body = (matched[3] ?? '')
    .replace(/<p>/gi, '')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .trim();
  const variant = /\sdata-orca-toggle\s*=\s*["']?(heading-[1-5])/i.exec(attrs)?.[1]?.toLowerCase() ?? null;
  return { title: decodeHtmlEntities(title), body, variant, plain: !/\sclass\s*=/.test(attrs), open: /\sopen\b/i.test(attrs) };
}
function detailsBlock(html: string, depth: number): JSONContent | null {
  const data = readDetails(html);
  if (depth >= 12 || !data) return null;
  const { title, body, variant, open, plain } = data;
  const summary = title ? convert(title, false) : { type: 'paragraph' };
  if (summary.type !== 'paragraph') return null;
  const children = parseBody(body, depth + 1).document.content;
  return {
    type: 'details',
    attrs: { open, plain, variant },
    content: [
      { type: 'detailsSummary', content: summary.content ?? [] },
      { type: 'detailsContent', content: children ?? [{ type: 'paragraph' }] },
    ],
  };
}
type OriginalBlock = { text: string; gap: string; node: JSONContent; list?: List };
export type MarkdownSource = { prefix: string; suffix: string; blocks: OriginalBlock[]; document: JSONContent };
export function parseMarkdownSource(input: string): MarkdownSource {
  const { prefix, body } = markdownParts(input);
  const parsed = parseBody(body, 0);
  parsed.prefix = prefix + parsed.prefix;
  return parsed;
}
// Ignore literal tags in code fences. Index matching HTML blocks in one
// pass so repeated incomplete tags cannot force quadratic rescans.
function detailsEnds(nodes: RootContent[]) {
  const stack: number[] = [];
  const ends = new Map<number, number>();
  nodes.forEach((node, index) => {
    if (node.type !== 'html') return;
    for (const [tag] of node.value.matchAll(/<\/?details\b[^>]*>/gi)) {
      if (!tag.startsWith('</')) {
        stack.push(index);
        continue;
      }
      const open = stack.pop();
      if (open !== undefined) ends.set(open, index);
    }
  });
  return ends;
}

// Use the original mdast line positions instead of counting rendered elements.
// Definitions, fenced code and non-rendering blocks otherwise shift notes.
export function previewBlocks(text: string, offset: number) {
  return (tree: Root) => {
    const nodes = tree.children,
      ends = detailsEnds(nodes);
    const rendered: RootContent[] = [];
    for (let i = 0; i < nodes.length; i++) {
      let block = nodes[i];
      if (!block) continue;
      const close = ends.get(i);
      const start = block.position?.start;
      let end = block.position?.end;
      if (start?.offset !== undefined && close !== undefined) {
        const last = nodes[close]?.position?.end;
        if (last?.offset !== undefined) {
          const section = readDetails(text.slice(start.offset, last.offset));
          if (section) {
            const header = parser.parse(section.title).children[0];
            const label = header?.type === 'paragraph' ? header.children : [{ type: 'text' as const, value: section.title }];
            block = {
              type: 'blockquote',
              data: { hName: 'details', hProperties: { open: section.open } },
              children: [
                { type: 'paragraph', data: { hName: 'summary' }, children: label },
                ...(parser.parse(section.body).children as Blockquote['children']),
              ],
            };
            end = last;
            i = close;
          }
        }
      }
      if (start && end) {
        block.data = {
          ...block.data,
          hProperties: {
            ...block.data?.hProperties,
            'data-markdown-start': start.line + offset,
            'data-markdown-end': end.line + offset,
          },
        };
      }
      rendered.push(block);
    }
    tree.children = rendered;
  };
}
// Only bypass the Markdown parsers for unambiguous, single-line paragraphs.
// Punctuation that could start Markdown, entities, links or HTML stays on the
// full path, as do indentation, trailing spaces and soft or hard line breaks.
const plainCharacters = /^[\p{L}\p{N}\p{M} ，。！？、：；（）]+$/u;
function plainParagraph(text: string): JSONContent {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function plainDocument(text: string): MarkdownSource | null {
  if (!text || /[^\p{L}\p{N}\p{M} ，。！？、：；（）\n]/u.test(text) || /(?:^|\n) | (?:\n|$)|[^\n]\n[^\n]/.test(text))
    return null;
  const blocks: OriginalBlock[] = [];
  let prefix = '',
    end = 0;
  for (const match of text.matchAll(/[^\n]+/g)) {
    const gap = text.slice(end, match.index);
    if (!blocks.length) prefix = gap;
    blocks.push({ text: match[0], gap: blocks.length ? gap : '', node: plainParagraph(match[0]) });
    end = match.index + match[0].length;
  }
  if (!blocks.length) return null;
  return { prefix, suffix: text.slice(end), blocks, document: { type: 'doc', content: blocks.map((b) => b.node) } };
}
function parseBody(text: string, depth: number): MarkdownSource {
  const plain = plainDocument(text);
  if (plain) return plain;
  const nodes = parser.parse(text).children;
  const ends = detailsEnds(nodes);
  let prefix = '',
    end = 0;
  const blocks: OriginalBlock[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    const start = node.position?.start.offset;
    let next = node.position?.end.offset;
    if (start === undefined || next === undefined) continue;
    let detail: JSONContent | null = null;
    if (node.type === 'html' && /^<details\b/i.test(node.value)) {
      const k = ends.get(i);
      const close = k !== undefined ? nodes[k]?.position?.end.offset : undefined;
      if (k !== undefined && close !== undefined) {
        next = close;
        i = k;
        detail = detailsBlock(text.slice(start, next), depth);
      }
    }
    const gap = text.slice(end, start);
    if (!blocks.length) prefix = gap;
    const value = text.slice(start, next);
    const block = { text: value, gap: blocks.length ? gap : '' };
    if (node.type === 'list' && !requiresLiteral(node)) {
      // mdast starts at the first marker, after the indentation stored in gap.
      // Give the list parser the same indentation on its first and later lines.
      const indent = gap.match(/[ \t]*$/)?.[0] ?? '';
      const converted = convert(indent + value, false);
      blocks.push({ ...block, list: node, node: converted.type === 'markdownLiteral' ? rawBlock(value) : converted });
    } else if (
      node.type === 'paragraph' &&
      node.children.length === 1 &&
      node.children[0]?.type === 'text' &&
      node.children[0].value === value &&
      plainCharacters.test(value) &&
      value.trim() === value
    ) {
      blocks.push({ ...block, node: plainParagraph(value) });
    } else {
      blocks.push({ ...block, node: detail ?? convert(value, requiresLiteral(node)) });
    }
    end = next;
  }
  const content = blocks.length ? blocks.map((b) => b.node) : [{ type: 'paragraph' }];
  return { prefix, suffix: text.slice(end), blocks, document: { type: 'doc', content } };
}
function printBlock(node: JSONContent) {
  if (node.type === 'markdownLiteral') return node.content?.map((n) => n.text).join('') ?? '';
  if (node.type === 'paragraph' && !node.content?.length) return '';
  return serializer.serialize({ type: 'doc', content: [node] }).replace(/^\n+|\n+$/g, '');
}
function lineCount(s: string) {
  let count = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) count++;
  return count;
}
type WrittenBlock = { body: string; gap: string; node: JSONContent; original: number | undefined; changed: boolean };

// Re-read only affected list groups. A trailing space can be present while
// typing but is not part of the Markdown paragraph on the next open.
function listKey(node: JSONContent) {
  const canonical = schema.nodeFromJSON(node).toJSON();
  return JSON.stringify(canonical, (key, value) => (key === 'text' && typeof value === 'string' ? value.trimEnd() : value));
}
function validateLists(rows: WrittenBlock[], prefix: string) {
  for (let i = 0; i < rows.length;) {
    const row = rows[i]!;
    if (!isList(row.node)) {
      i++;
      continue;
    }
    const start = i;
    let changed = false;
    while (i < rows.length && isList(rows[i]?.node)) {
      const current = rows[i]!;
      changed ||= current.changed || (i > start && current.original! !== rows[i - 1]!.original! + 1);
      i++;
    }
    if (!changed) continue;
    const group = rows.slice(start, i);
    let previous: string | undefined;
    let text = (start === 0 ? prefix : row.gap).match(/[ \t]*$/)?.[0] ?? '';
    for (const part of group) {
      const delimiter = listDelimiter(part.body);
      if (previous && previous === delimiter) {
        const parsed = parser.parse((part.gap.match(/[ \t]*$/)?.[0] ?? '') + part.body).children[0];
        if (parsed?.type !== 'list') throw new MarkdownListError();
        part.body = separateList(part.body, parsed, previous);
      }
      previous = listDelimiter(part.body);
      text += (part === row ? '' : part.gap) + part.body;
    }
    const read = parseBody(text, 0).blocks;
    if (read.length !== group.length || group.some((part, j) => listKey(part.node) !== listKey(read[j]!.node))) {
      throw new MarkdownListError();
    }
  }
}

// Use schema-normalized keys, including defaults added by ProseMirror.
// Unchanged blocks always retain their source, separators and line numbers.
export function markdownWriter(source: MarkdownSource, initial: JSONContent) {
  const keys = (initial.content ?? []).map((n) => JSON.stringify(n));
  return (doc: JSONContent) => {
    const nodes = doc.content ?? [];
    const current = nodes.map((n) => JSON.stringify(n));
    const origins = originalPositions(keys, current);
    const rows = nodes.map((node, index): WrittenBlock => {
      const original = origins[index];
      const block = original === undefined ? undefined : source.blocks[original];
      const changed = !block || current[index] !== keys[original!];
      const previous = origins[index - 1];
      const contiguous = previous !== undefined && original === previous + 1;
      const gap = index === 0 ? '' : contiguous && block?.gap ? block.gap : '\n\n' + (block?.gap.match(/[ \t]*$/)?.[0] ?? '');
      let body: string;
      if (block && !changed) body = block.text;
      else if (block?.list && isList(node))
        body = printList(block.text, block.list, JSON.parse(keys[original!]!), node, printBlock);
      else body = printBlock(node);
      return { body, gap, node, original, changed };
    });
    validateLists(rows, source.prefix);
    const ranges: NoteRange[] = [];
    let text = source.prefix,
      line = 1 + lineCount(text);
    for (const [index, { gap, body }] of rows.entries()) {
      if (!index && body && /^\ufeff?(?:---|\+\+\+)/.test(text) && !text.endsWith('\n')) {
        text += '\n';
        line++;
      }
      const start = line + lineCount(gap);
      line = start + lineCount(body);
      ranges.push({ lineNumber: line, ...(start < line ? { startLine: start } : {}) });
      text += gap + body;
    }
    return { text: text + source.suffix, ranges };
  };
}
