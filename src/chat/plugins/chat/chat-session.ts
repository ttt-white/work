import type { ChatProviderReply, ChatProviderResult, WorkChatReplyTarget } from '../../../../packages/plugin-sdk/src/sdk';

/** Text-only providers receive the same bounded quote shown by the shared composer. */
export function chatReplyText(value: string, target?: WorkChatReplyTarget | null): string {
  return target ? '> ' + target.excerpt.slice(0, 1600).split('\n').join('\n> ') + '\n\n' + value : value;
}

export type PluginChatTurn = {
  id: string;
  question: string;
  at: number;
  revision: string;
  result: ChatProviderResult;
  phase: 'working' | 'done' | 'stopped' | 'failed';
  problem?: string;
};
export const recentChatLimit = 20;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 20000): v is string => typeof v === 'string' && v.length <= max;
/** Validate the wire boundary before any plugin data enters host-owned controls. */
export function readChatReply(value: unknown): ChatProviderReply {
  if (!object(value) || JSON.stringify(value).length > 256 * 1024) throw new Error('聊天 provider 返回过大或无效的数据');
  const { result: r, state: s, generation: g, preview: p, draft: d } = value;
  if (
    r !== undefined &&
    (!object(r) ||
      !text(r['markdown']) ||
      (r['citations'] !== undefined &&
        (!Array.isArray(r['citations']) ||
          r['citations'].length > 64 ||
          r['citations'].some(
            (c) =>
              !object(c) ||
              !text(c['id'], 128) ||
              !text(c['title'], 1024) ||
              (c['detail'] !== undefined && !text(c['detail'], 2000)),
          ))) ||
      (r['warnings'] !== undefined &&
        (!Array.isArray(r['warnings']) || r['warnings'].length > 32 || r['warnings'].some((w) => !text(w, 2000)))) ||
      (r['procedure'] !== undefined &&
        (!object(r['procedure']) ||
          !text(r['procedure']['title'], 1024) ||
          !Array.isArray(r['procedure']['items']) ||
          r['procedure']['items'].length > 40 ||
          r['procedure']['items'].some(
            (i) =>
              !object(i) ||
              !text(i['kind'], 32) ||
              !text(i['text']) ||
              (i['title'] !== undefined && !text(i['title'], 1024)) ||
              (i['variant'] !== undefined && !text(i['variant'], 1024)) ||
              (i['requires'] !== undefined && !text(i['requires'], 1024)) ||
              (i['ref'] !== undefined && (!Number.isInteger(i['ref']) || Number(i['ref']) < 1 || Number(i['ref']) > 64)),
          ))))
  )
    throw new Error('聊天消息格式无效');
  if (
    s !== undefined &&
    (!object(s) ||
      !text(s['revision'], 2048) ||
      (s['modelLabel'] !== undefined && !text(s['modelLabel'], 1024)) ||
      (s['model'] !== undefined &&
        (!object(s['model']) ||
          !text(s['model']['key'], 128) ||
          !text(s['model']['agent'], 256) ||
          !text(s['model']['model'], 256) ||
          (s['model']['effort'] !== undefined && !text(s['model']['effort'], 256)))) ||
      (s['controls'] !== undefined &&
        (!Array.isArray(s['controls']) ||
          s['controls'].length > 8 ||
          new Set(s['controls'].map((c) => (object(c) ? c['id'] : null))).size !== s['controls'].length ||
          s['controls'].some(
            (c) =>
              !object(c) ||
              !text(c['id'], 64) ||
              !text(c['label'], 128) ||
              !text(c['value'], 256) ||
              !Array.isArray(c['options']) ||
              c['options'].length > 64 ||
              c['options'].some((o) => !object(o) || !text(o['value'], 256) || !text(o['label'], 256)),
          ))))
  )
    throw new Error('聊天状态格式无效');
  if (g !== undefined && (!object(g) || !text(g['prompt'], 64000) || !g['prompt'].trim())) throw new Error('模型提示格式无效');
  if (
    p !== undefined &&
    (!object(p) ||
      !text(p['title'], 1024) ||
      ('path' in p ? 'content' in p || !text(p['path'], 4096) || !p['path'] : !text(p['content'], 180000)))
  )
    throw new Error('原文预览格式无效');
  if (d !== undefined && (!object(d) || !text(d['taskId'], 64) || !text(d['input'], 100000))) throw new Error('任务草稿格式无效');
  return value as ChatProviderReply;
}
export function chatHistory(turns: PluginChatTurn[], revision: string): string[] {
  return turns
    .filter((t) => t.phase === 'done' && t.revision === revision && !!t.result.markdown)
    .slice(-3)
    .map((t) => t.question);
}
/** Both request identity and frame ownership must match; stopped/old messages cannot be revived. */
export function acceptsChatEvent(
  active: { id: string; lastSequence?: number } | null,
  instance: string,
  event: unknown,
): event is { instance: string; requestId: string; sequence: number; reply: unknown } {
  return (
    object(event) &&
    Number.isSafeInteger(event['sequence']) &&
    Number(event['sequence']) > (active?.lastSequence ?? 0) &&
    !!active &&
    event['instance'] === instance &&
    event['requestId'] === active.id
  );
}

export function readChatMemory(value: unknown): {
  draft: string;
  controls: Record<string, string>;
  revision?: string;
  turns: PluginChatTurn[];
} {
  const empty = { draft: '', controls: {}, turns: [] };
  if (!object(value) || value['version'] !== 1 || !text(value['draft'], 20000)) return empty;
  const controls: Record<string, string> = {};
  if (object(value['controls']))
    for (const [key, val] of Object.entries(value['controls']))
      if (/^[a-z0-9-]{1,64}$/.test(key) && text(val, 256)) controls[key] = val;
  const turns: PluginChatTurn[] = [];
  if (Array.isArray(value['turns']))
    for (const raw of value['turns'].slice(-recentChatLimit)) {
      if (
        !object(raw) ||
        !text(raw['id'], 128) ||
        !text(raw['question'], 4000) ||
        !text(raw['revision'], 4096) ||
        typeof raw['at'] !== 'number' ||
        !Number.isFinite(raw['at'])
      )
        continue;
      try {
        const result = readChatReply({ result: raw['result'] }).result;
        if (result)
          turns.push({
            id: raw['id'],
            question: raw['question'],
            revision: raw['revision'],
            at: raw['at'],
            result,
            phase: raw['phase'] === 'done' ? 'done' : 'stopped',
          });
      } catch {
        /* Invalidated or older cache entries never become native chat messages. */
      }
    }
  return { draft: value['draft'], controls, turns, ...(text(value['revision'], 2048) && { revision: value['revision'] }) };
}
