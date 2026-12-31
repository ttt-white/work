import type { Definition, Nodes, Paragraph, Root } from 'mdast';

const RASTER_EXTENSION = /\.(?:png|jpe?g|gif|webp)$/i;
const SCHEME = /^[a-z][\w+.-]*:/i;

export function isLocalImageSource(src: string): boolean {
  if (!src || /^[\\/]{2}/.test(src) || /^[#?]/.test(src)) return false;
  return /^file:/i.test(src) || /^[a-z]:[\\/]/i.test(src) || !SCHEME.test(src);
}

function imagePathKey(src: string | undefined): string | undefined {
  if (!src || !isLocalImageSource(src)) return;
  try {
    let path = src;
    if (/^file:/i.test(src)) {
      if (!/^file:\//i.test(src)) return;
      const url = new URL(src);
      if ((url.hostname && url.hostname !== 'localhost') || url.search || url.hash || url.username || url.password) return;
      path = url.pathname.replace(/^\/([a-z]:\/)/i, '$1');
    }
    path = decodeURIComponent(path).replace(/\\/g, '/');
    if (/^[\\/]{2}/.test(path) || path.includes('\0') || !RASTER_EXTENSION.test(path)) return;
    return path.replace(/(^|\/)\.\//g, '$1');
  } catch {
    return;
  }
}

export function isLocalRasterImagePath(src: string): boolean {
  return imagePathKey(src) !== undefined;
}

/** Authored links stay in place. Put one preview per local image immediately below the paragraph. */
export function remarkLinkedImagePreviews() {
  return (tree: Root) => {
    const definitions = new Map<string, Definition>();
    const collect = (node: Nodes) => {
      if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
      if ('children' in node) node.children.forEach(collect);
    };
    collect(tree);

    const previewParagraph = (paragraph: Paragraph): Paragraph | undefined => {
      const linked = new Map<string, { url: string; alt: string }>();
      const shown = new Set<string>();
      const visit = (node: Nodes) => {
        if (node.type === 'image' || node.type === 'imageReference') {
          const key = imagePathKey(node.type === 'image' ? node.url : definitions.get(node.identifier)?.url);
          if (key) shown.add(key);
          return;
        }
        if (node.type === 'link' || node.type === 'linkReference') {
          const url = node.type === 'link' ? node.url : definitions.get(node.identifier)?.url;
          const key = imagePathKey(url);
          const hasImage = node.children.some(containsImage);
          if (key && url && !hasImage && !linked.has(key)) {
            const alt = textOf(node).trim() || key.split('/').pop() || '图片';
            linked.set(key, { url, alt });
          }
        }
        if ('children' in node) node.children.forEach(visit);
      };
      visit(paragraph);
      const previews = Array.from(linked).filter(([key]) => !shown.has(key));
      if (previews.length === 0) return;
      return {
        type: 'paragraph',
        data: { hProperties: { dataNativeChatLinkedImage: '' } },
        children: previews.map(([, image]) => ({
          type: 'image',
          ...image,
          data: { hProperties: { dataNativeChatAutoImage: '' } },
        })),
      };
    };

    const rewrite = (node: Nodes) => {
      if (!('children' in node) || node.type === 'paragraph') return;
      let rewritten: Nodes[] | undefined;
      node.children.forEach((child, index) => {
        const previews = child.type === 'paragraph' ? previewParagraph(child) : undefined;
        rewrite(child);
        if (previews && !rewritten) rewritten = node.children.slice(0, index);
        rewritten?.push(child);
        if (previews) rewritten?.push(previews);
      });
      if (rewritten) (node as { children: Nodes[] }).children = rewritten;
    };
    rewrite(tree);
  };
}

function containsImage(node: Nodes): boolean {
  return node.type === 'image' || node.type === 'imageReference' || ('children' in node && node.children.some(containsImage));
}

function textOf(node: Nodes): string {
  if ('children' in node) return node.children.map(textOf).join('');
  return node.type === 'text' || node.type === 'inlineCode' ? node.value : '';
}
