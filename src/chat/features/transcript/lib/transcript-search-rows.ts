import type { ChatMessage } from '../../../types.ts';
import { formatTime, formatUserMessageForDisplay, turnStatus } from './transcript-display.ts';

// Send only rendered text to the worker. In particular never clone attachment
// data URLs, command output, tool arguments or collapsed thought histories.
export type SearchRow = { markdown: string[]; labels: string[] };
export type SearchRequest = { version: number; query: string; length: number; changes: [number, SearchRow][] };
export type SearchResult = { version: number; counts: Uint32Array };

export function searchRow(message: ChatMessage): SearchRow {
  const labels: string[] = [],
    markdown: string[] = [];
  if (message.kind === 'harness-switch' && message.harnessSwitch) {
    labels.push(message.harnessSwitch.fromModelLabel, message.harnessSwitch.toModelLabel, formatTime(message.timestamp));
  } else if (message.role === 'user') {
    for (const image of message.images ?? []) if (image.kind === 'file' || !image.dataUrl) labels.push(image.name);
    const quote = message.replyQuote;
    if (quote)
      labels.push(
        quote.author === 'agent' ? '回复了 ' + (quote.label ?? '智能体') : '回复了你的消息',
        '·',
        quote.excerpt.split(/\r?\n/).find((line) => line.trim()) ?? '',
      );
    const { display, skillName } = formatUserMessageForDisplay(message.markdown);
    if (skillName) labels.push('/skill:', skillName);
    markdown.push(display);
  } else {
    const { status, failureLabel, interruptedLabel } = turnStatus(message);
    if (status) labels.push(status, failureLabel, interruptedLabel);
    markdown.push(message.markdown);
  }
  return { markdown, labels };
}
