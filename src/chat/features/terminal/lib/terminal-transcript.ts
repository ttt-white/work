import type { TerminalLinkBuffer } from './terminal-links/terminal-link-buffer.ts';

// xterm distinguishes a soft wrap from a newline. A worker's JSON response
// can span many screen rows. Keep spaces inside quoted values intact.
export function terminalTranscript(buffer: TerminalLinkBuffer & { length: number }, limit = 64000) {
  const parts: string[] = [];
  let length = 0;
  for (let i = buffer.length - 1; i >= 0 && length < limit; i--) {
    const line = buffer.getLine(i);
    const wrapped = !!buffer.getLine(i + 1)?.isWrapped;
    const part = (line?.translateToString(!wrapped) ?? '') + (wrapped ? '' : '\n');
    parts.push(part);
    length += part.length;
  }
  return parts
    .reverse()
    .join('')
    .trim()
    .slice(-limit)
    .replace(/^[\udc00-\udfff]/, '');
}

// Some TUIs (including Pi) paint each padded row with cursor movements, so
// isWrapped is false even in the middle of an identifier. Only join a standalone
// protocol reply. The backend still checks the task, dispatch and outcome.
export function workerTerminalReply(output: string, dispatch: string, previous: string, prompt: string) {
  if (!dispatch.startsWith('dispatch_')) return;
  const lines = output.split('\n');
  let end = lines.length - 1;
  for (; end >= 0; end--) {
    if (lines[end]?.trimEnd().endsWith('}')) break;
  }
  if (end < 0) return;
  const parts: string[] = [];
  for (let i = end; i >= 0; i--) {
    const line = lines[i]!.trim().replace(/^[│┃•●⏺✦✧]\s*/u, '');
    if (!line) break;
    parts.push(line);
    if (!line.startsWith('{')) continue;
    const json = parts.reverse().join('');
    try {
      const reply = JSON.parse(json);
      const kind = reply.orchestration ?? reply.type;
      if (kind === 'worker_done') {
        if (
          reply.dispatchId !== dispatch ||
          !reply.taskId ||
          !['succeeded', 'failed'].includes(reply.outcome) ||
          typeof reply.body !== 'string' ||
          !reply.body.trim() ||
          reply.body === '中文成果、验证证据和风险'
        )
          return;
      } else if (!['ask', 'edit'].includes(kind) || typeof reply.question !== 'string' || !reply.question.trim()) return;
      // Never count a previous turn, a quoted example, or a pasted task as a new response.
      const compact = (value: string) => value.replace(/\s/g, '');
      const key = compact(json);
      if (compact(prompt).includes(key) || compact(previous).includes(key)) return;
      lines.splice(i, end - i + 1, json);
      return lines.join('\n');
    } catch {
      return;
    }
  }
  return undefined;
}
