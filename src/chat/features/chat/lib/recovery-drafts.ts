import type { WorkspaceFileScope } from '../../../../mygo.ts';
import { hostStorageKey, isRemote, remoteID } from '../../../shared/lib/remote-window.ts';

export const recoveryScope = (w: WorkspaceFileScope) =>
  JSON.stringify([w.path, w.branch, w.detached, ...(isRemote ? [remoteID] : [])]);
export const chatPrefix = hostStorageKey('work:session-draft:v2:');
const prefix = hostStorageKey('work:recovery:v1:');
const prefs = hostStorageKey('work:recovery-options:v1');
export const recoveryEvent = 'work-recovery-changed';
export type RecoveryContent = {
  kind: 'file' | 'commit' | 'plugin';
  scope: string;
  object: string;
  identity: string;
  base: string;
  text: string;
  version?: string;
};
export type RecoveryRow = Omit<RecoveryContent, 'kind'> & {
  kind: RecoveryContent['kind'] | 'chat';
  revision: string;
  when: number;
  path: string;
  branch: string;
  agent?: string;
};
export type RecoveryPolicy = { limit: number; days: number };
export function scopeParts(scope: string) {
  try {
    const parts: unknown = JSON.parse(scope);
    if (
      Array.isArray(parts) &&
      typeof parts[0] === 'string' &&
      typeof parts[1] === 'string' &&
      typeof parts[2] === 'boolean' &&
      parts.length === (isRemote ? 4 : 3) &&
      (!isRemote || parts[3] === remoteID)
    )
      return { path: parts[0], branch: parts[1], detached: parts[2] };
  } catch {
    /* Unknown future scopes stay untouched. */
  }
  return undefined;
}
const defaults: RecoveryPolicy = { limit: 4, days: 0 };
const valid = (p: RecoveryPolicy) => [1, 2, 4, 8].includes(p?.limit) && [0, 7, 30, 90].includes(p?.days);
const notify = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(recoveryEvent));
};
export function createRecovery(getStorage: () => Storage) {
  const keys = (storage: Storage) => {
    const result: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && (key.startsWith(prefix) || key.startsWith(chatPrefix))) result.push(key);
    }
    return result;
  };
  function policy() {
    try {
      const value = JSON.parse(getStorage().getItem(prefs) ?? 'null');
      if (value?.v === 1 && valid(value)) return { limit: value.limit as number, days: value.days as number };
    } catch {
      /* defaults */
    }
    return defaults;
  }
  function configure(value: RecoveryPolicy) {
    if (!valid(value)) throw new Error('容量或保留时间无效');
    getStorage().setItem(prefs, JSON.stringify({ ...value, v: 1 }));
    notify();
  }
  function size() {
    const s = getStorage();
    return keys(s).reduce((sum, key) => sum + 2 * (key.length + (s.getItem(key)?.length ?? 0)), 0);
  }
  function read(revision: string): RecoveryRow | undefined {
    const chat = revision.startsWith(chatPrefix);
    if (!chat && !revision.startsWith(prefix)) return;
    const raw = getStorage().getItem(revision);
    if (!raw) return;
    try {
      const v = JSON.parse(raw);
      if (!v || typeof v.text !== 'string' || typeof v.scope !== 'string') return;
      const scope = scopeParts(v.scope);
      if (!scope) return;
      const when = Number(revision.slice((chat ? chatPrefix : prefix).length).split(':')[0]);
      if (!Number.isSafeInteger(when) || when < 0) return;
      const meta = { revision, when, path: scope.path, branch: scope.branch, scope: v.scope as string, text: v.text as string };
      if (chat && typeof v.id === 'string' && typeof v.agent === 'string' && v.text.trim() && v.text.length <= 40000)
        return { ...meta, kind: 'chat', object: v.id, agent: v.agent, identity: '', base: '' };
      if (
        !chat &&
        v.v === 1 &&
        ['file', 'commit', 'plugin'].includes(v.kind) &&
        typeof v.object === 'string' &&
        typeof v.base === 'string' &&
        typeof v.identity === 'string' &&
        (!v.version || typeof v.version === 'string')
      )
        return { ...meta, kind: v.kind, object: v.object, identity: v.identity, base: v.base, version: v.version ?? '' };
    } catch {
      /* One malformed revision must not hide independent drafts. */
    }
    return;
  }
  function list() {
    return keys(getStorage())
      .flatMap((k) => read(k) ?? [])
      .sort((a, b) => b.when - a.when || b.revision.localeCompare(a.revision));
  }
  function remove(key: string) {
    if (read(key)) {
      getStorage().removeItem(key);
      notify();
    }
  }
  function clean(now = Date.now()) {
    const { days } = policy();
    if (!days) return 0;
    const expired = list().filter((r) => r.when > 0 && now - r.when > days * 86400000);
    for (const item of expired) getStorage().removeItem(item.revision);
    if (expired.length) notify();
    return expired.length;
  }
  function check(raw: string, previous: string) {
    const s = getStorage();
    const prior = previous ? s.getItem(previous) : null;
    if (
      size() + 2 * (raw.length + prefix.length + 52 - (prior === null ? 0 : prior.length + previous.length)) >
      policy().limit * 1048576
    )
      throw new Error('草稿容量不足，请在「活动 → 草稿与恢复」清理草稿或提高上限');
  }
  let lastTime = 0;
  function save(data: RecoveryContent, previous = '') {
    const s = getStorage();
    if (!scopeParts(data.scope)) throw new Error('无法确定草稿所属的工作区');
    const raw = JSON.stringify({
      v: 1,
      kind: data.kind,
      scope: data.scope,
      object: data.object,
      identity: data.identity,
      base: data.base,
      text: data.text,
      version: data.version ?? '',
    });
    check(raw, previous);
    lastTime = Math.max(lastTime + 1, Date.now());
    const revision = prefix + lastTime + ':' + crypto.randomUUID();
    // Write first. A peer may have replaced the revision we originally read.
    s.setItem(revision, raw);
    if (previous.startsWith(prefix)) s.removeItem(previous);
    notify();
    return revision;
  }
  return { save, list, read, remove, policy, configure, size, clean, check };
}
export const recovery = createRecovery(() => window.localStorage);
export function recoveryError(error: unknown) {
  return error instanceof Error && error.name === 'Error' ? error.message : '本地存储不可用或已满，请先手动保存内容并清理草稿';
}

// Debounce each editor independently and flush on page hide or explicit save.
export function createEditorSnapshots(report: (message: string) => void) {
  const revisions = new WeakMap<object, string>();
  const pending = new Map<object, { read: () => RecoveryContent | undefined; timer: number; deadline: number }>();
  const bind = (owner: object, revision: string) => revisions.set(owner, revision);
  function stop(owner: object) {
    const item = pending.get(owner);
    if (item) {
      window.clearTimeout(item.timer);
      window.clearTimeout(item.deadline);
      pending.delete(owner);
    }
  }
  function clear(owner: object) {
    stop(owner);
    try {
      const previous = revisions.get(owner);
      if (previous) recovery.remove(previous);
      revisions.delete(owner);
    } catch (e) {
      report(recoveryError(e));
    }
  }
  function write(owner: object, data: RecoveryContent | undefined) {
    if (!data) return clear(owner);
    stop(owner);
    try {
      bind(owner, recovery.save(data, revisions.get(owner)));
    } catch (e) {
      report(recoveryError(e));
    }
  }
  function flush(owner: object) {
    const item = pending.get(owner);
    if (item) write(owner, item.read());
  }
  function schedule(owner: object, read: () => RecoveryContent | undefined) {
    const old = pending.get(owner);
    if (old) window.clearTimeout(old.timer);
    pending.set(owner, {
      read,
      timer: window.setTimeout(() => flush(owner), 250),
      deadline: old?.deadline ?? window.setTimeout(() => flush(owner), 1600),
    });
  }
  function flushAll() {
    for (const owner of pending.keys()) flush(owner);
  }
  return { bind, clear, write, schedule, flushAll };
}
