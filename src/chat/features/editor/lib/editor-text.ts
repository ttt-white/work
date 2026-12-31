export type EditorEndOfLine = 'auto' | 'lf' | 'crlf';

export function modelText(value: string) {
  return value.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
}

function newLine(baseline: string, setting: EditorEndOfLine, windows: boolean) {
  if (!baseline.includes('\n')) return setting === 'crlf' || (setting === 'auto' && windows) ? '\r\n' : '\n';
  if (!baseline.includes('\r')) return '\n';
  const count = baseline.match(/\n/g)?.length ?? 0;
  const crlf = baseline.match(/\r\n/g)?.length ?? 0;
  return crlf * 2 >= count ? '\r\n' : '\n';
}

// A model exposes LF without the byte order mark. Compare before restoring
// the dominant line ending so an undo also restores a mixed-EOL file exactly.
export function diskText(baseline: string, value: string, setting: EditorEndOfLine, windows: boolean) {
  const text = modelText(value);
  if (text === modelText(baseline)) return baseline;
  const bom = baseline.startsWith('\ufeff') || value.startsWith('\ufeff') ? '\ufeff' : '';
  return bom + (newLine(baseline, setting, windows) === '\r\n' ? text.replaceAll('\n', '\r\n') : text);
}

export function withFinalNewline(value: string, setting: EditorEndOfLine, windows: boolean) {
  if (!value || value === '\ufeff' || /[\r\n]$/.test(value)) return value;
  const last = value.lastIndexOf('\n');
  return value + (last < 0 ? newLine(value, setting, windows) : value[last - 1] === '\r' ? '\r\n' : '\n');
}

// Monaco reports the next line's column 1 when a selection includes a trailing newline.
export function codeWithContext(path: string, language: string, start: number, end: number, text: string) {
  const last = end > start && text.endsWith('\n') ? end - 1 : end;
  const range = last === start ? 'Line: ' + start : 'Lines: ' + start + '-' + last;
  const tag = language === 'plaintext' ? '' : language === 'typescript' ? 'ts' : language === 'javascript' ? 'js' : language;
  let size = 3;
  for (const run of text.matchAll(/\x60{3,}/g)) size = Math.max(size, run[0].length + 1);
  const fence = '\x60'.repeat(size);
  return 'File: ' + path + '\n' + range + '\n\n' + fence + tag + '\n' + text.replace(/\r?\n$/, '') + '\n' + fence;
}
