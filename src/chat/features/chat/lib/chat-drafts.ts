// One immutable localStorage entry per saved revision. A second window can
// replace the version it read, but cannot remove another window's newer edit.
export type DraftTarget = {
  id: string;
  scope: string;
  revision: string;
  agent: string;
  source: string;
};
export type SavedDraft = DraftTarget & { text: string };
const maxLength = 40_000;
const maxDrafts = 30;

export function createChatDrafts(getStorage: () => Storage, prefix: string, legacyKey: string, protection?: { check:(raw:string,previous:string)=>void; report:(error:unknown)=>void }) {
  const keys = (storage: Storage) => {
    const records: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) records.push(key);
    }
    return records.sort();
  };
  let lastTime = 0;
  function save(target: DraftTarget, value: string) {
    if (!target.scope) return;
    try {
      const storage = getStorage();
      const previous = target.revision;
      let revision = '';
      if (value.trim()) {
        const { id, scope, agent, source } = target;
        lastTime = Math.max(lastTime + 1, Date.now());
        revision = prefix + lastTime + ':' + crypto.randomUUID();
        const raw = JSON.stringify({ id, scope, agent, source, text: value.slice(0, maxLength) });
        protection?.check(raw,previous);
        storage.setItem(revision, raw);
        if (value.length>maxLength) protection?.report(new Error('聊天草稿仅备份前 40,000 个字符，请另存超出部分'));
      }
      target.revision = revision;
      if (previous) storage.removeItem(previous);
      if (revision) {
        const all = keys(storage);
        if (all.length>maxDrafts) protection?.report(new Error('已达到聊天草稿上限，仅保留最近 30 份'));
        for (const key of all.slice(0, -maxDrafts)) storage.removeItem(key);
      }
    } catch (e) {
      protection?.report(e);
      // Keep the old revision when a write fails (quota, restricted WebView).
    }
  }

  // A legacy path cannot identify a conversation. Recover it separately,
  // under a deterministic key so two windows migrating it produce one copy.
  function migrate(storage: Storage, path: string, scope: string) {
    const raw = storage.getItem(legacyKey);
    if (!raw) return;
    const old = JSON.parse(raw) as Record<string, unknown>;
    const text = old?.[path];
    if (typeof text !== 'string' || !text.trim() || text.length > maxLength) return;
    const revision = prefix + '0000000000000:legacy:' + path;
    if (!storage.getItem(revision)) {
      storage.setItem(revision, JSON.stringify({ id: crypto.randomUUID(), scope, text, agent: '', source: '' }));
    }
    if (storage.getItem(legacyKey) !== raw) return;
    delete old[path];
    if (Object.keys(old).length) storage.setItem(legacyKey, JSON.stringify(old));
    else storage.removeItem(legacyKey);
  }

  function load(path: string, scope: string) {
    const result: SavedDraft[] = [];
    if (!path) return result;
    try {
      const storage = getStorage();
      try { migrate(storage, path, scope); } catch { /* A malformed legacy map must not hide newer drafts. */ }
      const seen = new Set<string>();
      for (const revision of keys(storage).slice(-maxDrafts)) {
        try {
          const value = JSON.parse(storage.getItem(revision) ?? 'null') as Partial<SavedDraft> | null;
          if (value?.scope !== scope || typeof value.text !== 'string' || !value.text.trim() || value.text.length > maxLength ||
              typeof value.id !== 'string' || !value.id || typeof value.agent !== 'string' || typeof value.source !== 'string') continue;
          // Two windows can edit the same restored draft concurrently. Both
          // revisions survive and get independent identities when reopened.
          const id = seen.has(value.id) ? crypto.randomUUID() : value.id;
          seen.add(id);
          result.push({ id, scope, revision, text: value.text, source: value.source, agent: value.agent });
        } catch { /* Skip only this damaged entry. */ }
      }
    } catch { /* Storage may be unavailable. */ }
    return result;
  }
  // A generated branch can be named after a request has already started.
  // Keep revision keys stable so a late acknowledgment can still remove its own draft.
  function renameScope(previous: string, scope: string) {
    if (!previous || !scope || previous === scope) return;
    try {
      const storage = getStorage();
      for (const revision of keys(storage)) {
        try {
          const raw = storage.getItem(revision);
          if (!raw) continue;
          const value = JSON.parse(raw) as Partial<SavedDraft> | null;
          if (value?.scope === previous && storage.getItem(revision) === raw) {
            storage.setItem(revision, JSON.stringify({ ...value, scope }));
          }
        } catch { /* Preserve an unreadable revision. */ }
      }
    } catch { /* An unavailable storage area cannot block the branch rename. */ }
  }
  return { save, load, renameScope };
}
