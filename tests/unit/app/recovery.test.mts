import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecovery, recoveryScope, chatPrefix } from '../../../src/chat/features/chat/lib/recovery-drafts.ts';
function fixture() {
  const values = new Map<string, string>();
  const storage = {
    get length() {
      return values.size;
    },
    key: (n: number) => [...values.keys()][n] ?? null,
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
    clear: () => values.clear(),
  };
  return { a: createRecovery(() => storage), b: createRecovery(() => storage), storage };
}
const scope = recoveryScope({ path: '/test', branch: 'main', detached: false });
const data = { kind: 'file' as const, scope, object: 'demo', base: 'first', identity: 'dir', text: 'draft' };
test('two windows replace only the draft revision each has read', () => {
  const { a, b, storage } = fixture();
  const first = a.save(data);
  const second = b.save({ ...data, text: 'peer' }, first);
  const third = a.save({ ...data, text: 'mine' }, first);
  assert.equal(b.list().length, 2);
  assert.equal(a.read(second)?.text, 'peer');
  b.remove(second);
  assert.equal(a.read(third)?.text, 'mine');
  storage.setItem(chatPrefix + '100:old', JSON.stringify({ scope, agent: 'pi', id: 'a', text: 'old' }));
  assert.ok(a.list().some((r) => r.kind === 'chat'));
  assert.equal(a.clean(Date.now() + 91 * 86400000), 0);
  a.configure({ limit: 1, days: 30 });
  assert.equal(b.clean(), 1);
  assert.throws(() => b.save({ ...data, text: 'x'.repeat(600000) }, third), /容量/);
  assert.equal(a.read(third)?.text, 'mine');
  storage.setItem = () => {
    throw new Error('quota');
  };
  assert.throws(() => a.save(data, third));
  assert.equal(a.read(third)?.text, 'mine');
});
test('commit drafts stay separate across worktrees and branches', () => {
  const { a, b } = fixture();
  for (const path of ['/a', '/b'])
    for (const branch of ['main', 'feature'])
      a.save({ ...data, kind: 'commit', scope: recoveryScope({ path, branch, detached: false }) });
  assert.equal(new Set(b.list().map((r) => r.scope)).size, 4);
});
