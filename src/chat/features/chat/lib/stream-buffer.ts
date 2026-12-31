import type { ChatMessage, ToolLine, ToolDiffFile } from '../../../types.ts';

// Preserve explicit diffs from older callers. New chat chunks only pass a line.
type ToolUpdate = { line: ToolLine; diff?: ToolDiffFile };
export type StreamPatch = { text: string; reasoning: string; tools: ToolUpdate[] };

export function applyStreamPatch(message: ChatMessage, patch: StreamPatch): ChatMessage {
  const next: ChatMessage = {
    ...message,
    streamingPhase: patch.reasoning && !patch.text ? 'thinking' : 'streaming',
    markdown: message.markdown + patch.text,
  };
  if (patch.reasoning) next.reasoning = (message.reasoning ?? '') + patch.reasoning;
  if (patch.tools.length) {
    const lines = message.toolRun?.lines.slice() ?? [];
    const diffs = message.toolRun?.diffs?.slice() ?? [];
    const byId = new Map<string, number>();
    lines.forEach((line, i) => {
      if (line.callId) byId.set(line.callId, i);
    });
    for (const { line, diff } of patch.tools) {
      const at = line.callId ? byId.get(line.callId) : undefined;
      if (at !== undefined) lines[at] = line;
      else {
        if (line.callId) byId.set(line.callId, lines.length);
        lines.push(line);
      }
      if (diff) diffs.push(diff);
    }
    next.toolRun = { title: '执行了 ' + lines.length + ' 次工具调用', lines, ...(diffs.length ? { diffs } : {}) };
  }
  return next;
}

// A deadline also drains hidden windows, where rAF may never fire.
export function createStreamBuffer(publish: (patch: StreamPatch) => void) {
  let pending: StreamPatch | undefined;
  let frame: number | undefined, timer: number | undefined;
  function flush() {
    if (!pending) return;
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    const patch = pending;
    pending = undefined;
    publish(patch);
  }
  function batch() {
    if (!pending) {
      pending = { text: '', reasoning: '', tools: [] };
      frame = window.requestAnimationFrame(flush);
      timer = window.setTimeout(flush, 100);
    }
    return pending;
  }
  return {
    text: (value: string) => {
      batch().text += value;
    },
    reasoning: (value: string) => {
      batch().reasoning += value;
    },
    tool: (value: ToolUpdate) => {
      batch().tools.push(value);
    },
    flush,
  };
}
