export type TextDraft = { text: string };
export type DraftScope = { host: string; project: string; branch: string };
type Saved = { updatedAt: number; drafts: Record<string, TextDraft> };
const prefix = 'work-mobile-drafts-v1:';
export const draftLifetime = 7 * 24 * 60 * 60 * 1000;
const hostPrefix = (host: string) => prefix + JSON.stringify(host) + ':';
const preference = (host: string) => hostPrefix(host) + 'enabled';
const scopeKey = (scope: DraftScope) => hostPrefix(scope.host) + JSON.stringify([scope.project, scope.branch]);

// Content persistence is opt-in. Device identity storage remains independent.
// Store only unsent text; images, editor buffers, replies and approvals stay in memory.
export function mobileDraftStore(storage: Storage, now = Date.now) {
  function read(key: string): Saved | undefined {
    const raw = storage.getItem(key);
    if (!raw) return;
    try {
      const row = JSON.parse(raw) as Saved;
      if (!Number.isFinite(row.updatedAt) || row.updatedAt > now() || now() - row.updatedAt >= draftLifetime) {
        storage.removeItem(key);
        return;
      }
      return { updatedAt: row.updatedAt, drafts: textOnly(row.drafts) };
    } catch {
      return;
    }
  }
  function keys(host: string) {
    const found: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(hostPrefix(host)) && key !== preference(host)) found.push(key);
    }
    return found;
  }
  const enabled = (host: string) => storage.getItem(preference(host)) === 'true';
  return {
    enabled,
    setEnabled(host: string, value: boolean) {
      if (value) storage.setItem(preference(host), 'true');
      else {
        storage.removeItem(preference(host));
        for (const key of keys(host)) storage.removeItem(key);
      }
    },
    load(scope: DraftScope) {
      return enabled(scope.host) && scope.project ? (read(scopeKey(scope))?.drafts ?? {}) : {};
    },
    save(scope: DraftScope, drafts: Record<string, TextDraft>) {
      if (!enabled(scope.host) || !scope.project) return;
      const key = scopeKey(scope);
      const text = textOnly(drafts);
      if (!Object.keys(text).length) {
        storage.removeItem(key);
        return;
      }
      storage.setItem(key, JSON.stringify({ updatedAt: now(), drafts: text }));
      const records = keys(scope.host).flatMap((key) => {
        const row = read(key);
        return row ? [{ key, updatedAt: row.updatedAt }] : [];
      });
      records.sort((a, b) => b.updatedAt - a.updatedAt);
      for (const row of records.slice(24)) storage.removeItem(row.key);
    },
  };
}

function textOnly(value: Record<string, TextDraft>): Record<string, TextDraft> {
  const result: Record<string, TextDraft> = Object.create(null);
  let size = 0;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, draft] of Object.entries(value)) {
    if ((!key.startsWith('chat:') && !key.startsWith('terminal:') && key !== 'git') || key.length > 4096) continue;
    if (!draft || typeof draft.text !== 'string' || !draft.text) continue;
    size += key.length + draft.text.length;
    if (size > 512 * 1024 || Object.keys(result).length >= 64)
      throw new Error('文本草稿过多，本次未保存恢复副本，请先复制或发送部分草稿。');
    result[key] = { text: draft.text };
  }
  return result;
}
