import type { CodexResume, Model, SessionMessagePreview, TurnRequest } from '../../../mygo.ts';
import { antigravityContext, startsWithCommand } from '../../features/chat/lib/turn-content.ts';

// A slice can begin on the low surrogate of an emoji. Skip that code unit
// instead of sending a replacement character to the provider.
function textTail(text: string, limit: number) {
  if (text.length <= limit) return text;
  const start = text.length - limit;
  const first = text.charCodeAt(start);
  return text.slice(first >= 0xdc00 && first <= 0xdfff ? start + 1 : start);
}

// Keep the most recent text in its original role order, including consecutive
// assistant messages and unanswered user prompts. This is also the replay tail.
export function recentMessages(messages: SessionMessagePreview[]) {
  const tail: SessionMessagePreview[] = [];
  let remaining = 48000;
  for (let i = messages.length - 1; i >= 0 && remaining > 0 && tail.length < 24; i--) {
    const row = messages[i]!;
    if ((row.role !== 'user' && row.role !== 'assistant') || !row.text.trim()) continue;
    const text = textTail(row.text, remaining);
    if (!text) break;
    tail.push({ role: row.role, text });
    remaining -= text.length;
    if (text.length < row.text.length) break;
  }
  return tail.reverse();
}

export function chatContent(
  agent: string,
  asked: string,
  history: SessionMessagePreview[],
  resume?: CodexResume,
): Pick<TurnRequest, 'prompt' | 'history' | 'displayHistory' | 'resume'> {
  if (agent === 'codex' && !resume) return { prompt: asked, history };
  const display = history.length ? { displayHistory: history } : {};
  if (agent === 'codex' && resume) return { prompt: asked, resume, ...display };
  if (!history.length || startsWithCommand(asked)) return { prompt: asked, ...display };
  const text = textTail(history.map((m) => (m.role === 'user' ? '用户：' : '助手：') + m.text).join('\n\n'), 48000);
  const prior = agent === 'antigravity' ? antigravityContext(text) : text;
  return { prompt: '以下为之前的对话记录，仅作上下文：\n' + prior + '\n\n当前请求：' + asked, ...display };
}

export function historyModel(models: Model[], agent: string, value: string) {
  const options = models.filter((m) => m.agent === agent);
  return (
    options.find((m) => m.value === value) ??
    options.find((m) => value && (m.value.endsWith('/' + value) || value.endsWith('/' + m.value))) ??
    options.find((m) => m.default) ??
    options[0]
  );
}
