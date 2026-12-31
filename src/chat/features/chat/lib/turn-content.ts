import type { ChatMessage, QueuedMessage } from '../../../types.ts';
import type { TurnImage } from '../../../../mygo.ts';

export function startsWithCommand(text: string) {
  return /^\/[^/\s\\]+(?=\s|$)/u.test(text);
}

// agy expands /names at word boundaries anywhere in a text block. Escape
// quoted context without changing the current request or absolute paths.
export function antigravityContext(text: string) {
  return text.replace(/(^|[\s\u0085])\/(?=[^\s\u0085/]+(?:[\s\u0085]|$))/gu, '$1/\u200b');
}

/** Commands have their own argument grammar. Never feed history or host
 * instructions to an extension as arguments. Only explicit user content
 * belongs after the command. Native Codex history travels separately. */
export function turnContent(
  item: Pick<QueuedMessage, 'targetAgent' | 'markdown' | 'images' | 'replyQuote'>,
  history: ChatMessage[],
) {
  const body = item.markdown || '请分析附件';
  const command = startsWithCommand(body);
  const parts: string[] = [];
  const images: TurnImage[] = [];
  if (item.replyQuote) parts.push('引用：' + item.replyQuote.excerpt);
  for (const file of item.images) {
    if (file.kind === 'file') parts.push('附件 ' + file.name + '：\n' + (file.text ?? ''));
    else
      images.push({
        mime: file.dataUrl.slice(5, file.dataUrl.indexOf(';')),
        data: file.dataUrl.slice(file.dataUrl.indexOf(',') + 1),
      });
  }
  const protect = item.targetAgent === 'antigravity' ? antigravityContext : (text: string) => text;
  if (item.targetAgent === 'antigravity')
    parts.forEach((value, index) => {
      parts[index] = protect(value);
    });
  if (command || item.targetAgent === 'codex') {
    // Pi splits on the first literal space, even for multiline arguments.
    const text = command && item.targetAgent === 'pi' ? body.replace(/^(\/\S+)(?:\r\n|[\n\r\t])/u, '$1 ') : body;
    const piSeparator = item.targetAgent === 'pi' && parts.length && !text.includes(' ') ? ' ' : '';
    parts.unshift(text + piSeparator);
  } else {
    const prior = history
      .filter((m) => m.markdown && !m.stopped && !m.streaming && !m.failed && m.kind !== 'harness-switch')
      .slice(-24)
      .map((m) => (m.role === 'user' ? '用户：' : '助手：') + m.markdown)
      .join('\n\n')
      .slice(-48000);
    if (prior) parts.unshift('以下为之前的对话记录，仅作上下文：\n' + protect(prior));
    parts.push('当前请求：' + body);
  }
  return { prompt: parts.join('\n\n'), images };
}

function sameQueueSettings(items: readonly QueuedMessage[]) {
  const first = items[0];
  return (
    !first ||
    items.every(
      (item) =>
        item.targetAgent === first.targetAgent &&
        item.settings.model === first.settings.model &&
        item.settings.effort === first.settings.effort &&
        item.settings.fast === first.settings.fast &&
        item.settings.permissionMode === first.settings.permissionMode &&
        item.settings.plan === first.settings.plan,
    )
  );
}

export type QueueBatchBlock = 'stopping' | 'working' | 'editing' | 'command' | 'settings' | 'limits';

// Use the current queue again at dispatch time. A late edit can turn an
// ordinary card into a command while the send button is still on screen.
export function queueBatchBlock(session: {
  queue: readonly QueuedMessage[];
  isStopping: boolean;
  isWorking: boolean;
  editingQueueId: string | null;
}): QueueBatchBlock | undefined {
  const { queue } = session;
  if (session.isStopping) return 'stopping';
  if (session.editingQueueId !== null) return 'editing';
  if (session.isWorking) return 'working';
  if (queue.some((item) => startsWithCommand(item.markdown.trimStart()))) return 'command';
  if (!sameQueueSettings(queue)) return 'settings';
  if (queue.reduce((n, item) => n + item.images.length, 0) > 6) return 'limits';
  return undefined;
}
