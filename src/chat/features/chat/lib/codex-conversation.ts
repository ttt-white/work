import type { ChatMessage } from '../../../types.ts';
import type { CodexResume, SessionMessagePreview } from '../../../../mygo.ts';

// Only an explicit handle, never a replay's sourceSessionId alone, authorizes
// continuing the native thread. The Go side also checks the journal and cwd.
export function storedCodexResume(value: unknown, source: unknown): CodexResume | null {
  if (!value || typeof value !== 'object') return null;
  const { threadId, filePath } = value as Record<string, unknown>;
  if (typeof threadId !== 'string' || typeof filePath !== 'string' || !filePath.endsWith('.jsonl')) return null;
  if (source !== `codex:${threadId}` || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(threadId)) return null;
  return { threadId, filePath };
}

export function codexSeedHistory(messages: ChatMessage[]): SessionMessagePreview[] {
  const rows: SessionMessagePreview[] = [];
  let remaining = 48000;
  for (let i = messages.length - 1; i >= 0 && remaining > 0 && rows.length < 24; i--) {
    const m = messages[i];
    if (!m || m.kind === 'harness-switch' || m.stopped || m.failed || m.streaming || !m.markdown.trim()) continue;
    const text = m.markdown.slice(-remaining);
    rows.push({ role: m.role, text });
    remaining -= text.length;
  }
  return rows.reverse();
}
