// Reply quote formatting shared by selection quoting and reply context, ported from Orca.

/** The words a reply quotes: every line becomes a markdown quote line with a blank line after. */
export function formatNativeChatQuote(text: string): string {
  const lines = text.trim().split(/\r\n|[\r\n\u2028\u2029]/);
  return `${lines.map((line) => (line.trim() ? `> ${line}` : '>')).join('\n')}\n\n`;
}

/** The quote after what the draft holds, as typing it would. */
export function appendNativeChatQuote(draft: string, quote: string): string {
  const kept = draft.trimEnd();
  return kept === '' ? quote : `${kept}\n\n${quote}`;
}
