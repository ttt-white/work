// Keep these guards out of the rich editor chunk. Large files must open
// without loading or constructing a whole ProseMirror document.
export function richMarkdownSize(content: string) {
  const bytes =
    content.length * 3 <= 600 * 1024
      ? content.length
      : content.length > 1024 * 1024
        ? content.length
        : new TextEncoder().encode(content).length;
  if (bytes > 1024 * 1024) return 'source';
  if (bytes > 600 * 1024) return 'confirm';
  // A short file can still mount thousands of DOM blocks. Count blank-line
  // boundaries cheaply, stopping as soon as the optional guard is reached.
  if (content.length >= 6000) {
    let boundaries = 0;
    const separator = /\r?\n[ \t]*\r?\n(?=[^\r\n])/g;
    while (separator.test(content)) {
      if (++boundaries >= 2000) return 'dense';
    }
  }
  return 'rich';
}

export function markdownParts(content: string) {
  const text = content.replace(/\r\n?/g, '\n');
  const preamble = /^\ufeff?(---|\+\+\+)[ \t]*\n(?:[\s\S]*?\n)??\1[ \t]*(?:\n|$)/.exec(text)?.[0] ?? '';
  const prefix = preamble || (text.startsWith('\ufeff') ? '\ufeff' : '');
  return {
    prefix,
    body: text.slice(prefix.length),
    frontMatter: preamble
      ? preamble
          .slice(preamble.indexOf('\n') + 1)
          .replace(/(?:^|\n)(?:---|\+\+\+)[ \t]*\n?$/, '')
          .trim()
      : null,
  };
}

// Resolve links in the document's folder. Leave any decoding of a file
// name to the existing file/media handlers, including escaped # and %.
export function documentLink(path: string, url: string) {
  if (!url || /^(?:[a-z][\w+.-]*:|[\\/#?])/i.test(url)) return url;
  const segments = path.split('/').slice(0, -1).map(encodeURIComponent);
  for (const part of url.split('/')) {
    if (part === '.' || !part) continue;
    if (part === '..') {
      if (!segments.length) return '';
      segments.pop();
    } else segments.push(part);
  }
  return segments.join('/');
}
