// Persist only the browser device identity and the host grants. Project data,
// terminal output and AI messages never enter browser device storage.
type Vault = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer; revision: number };
const table = 'devices';
const name = 'current';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Keep the original database so paired phones retain their non-exportable device key.
    const request = indexedDB.open('chat-mobile-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(table);
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new Error('请允许此网站使用浏览器存储，并关闭其他手机页面后刷新'));
  });
}

function record(db: IDBDatabase, next?: Vault): Promise<Vault | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(table, next ? 'readwrite' : 'readonly');
    const store = tx.objectStore(table);
    const get = store.get(name);
    let current: Vault | undefined;
    get.onsuccess = () => {
      try {
        current = get.result as Vault | undefined;
        if (!next) return;
        if ((current?.revision ?? 0) + 1 !== next.revision) {
          tx.abort();
          return;
        }
        store.put(next, name);
      } catch {
        // WebKit can throw DataCloneError synchronously for a CryptoKey.
        // Abort here so the caller gets a storage rejection, not a Worker error.
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(current);
    tx.onabort = tx.onerror = () => reject(new Error('设备存储不可用或已被其他标签页修改，请刷新'));
  });
}

export async function identityStore() {
  const db = await open();
  const saved = await record(db);
  let revision = saved?.revision ?? 0;
  // A locked/corrupt record must never silently replace a paired identity.
  const key = saved
    ? saved.key
    : await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  if (!(key instanceof CryptoKey) || key.extractable) throw new Error('请使用支持 Web Crypto 的浏览器');
  const initial = saved
    ? new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv }, key, saved.data))
    : undefined;
  return {
    initial,
    async save(raw: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(raw));
      await record(db, { key, iv, data, revision: revision + 1 });
      revision++;
    },
  };
}
