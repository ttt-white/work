import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftLifetime, mobileDraftStore } from '../../../src/chat/mobile/chat/draft-recovery.ts';

function fixture() {
  const values = new Map<string, string>();
  const storage = {
    get length() {
      return values.size;
    },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
  let time = 100;
  return {
    store: mobileDraftStore(storage, () => time),
    values,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
const scope = { host: 'host-one', project: '/project', branch: 'main' };

test('手机文本草稿默认不保存，开启后只保存可恢复输入，发送后删除副本', () => {
  const { store, values } = fixture();
  const drafts = {
    'chat:new': { text: '中文🙂草稿', images: [{ data: 'private-image' }] },
    'terminal:one': { text: 'echo inspect' },
    git: { text: '提交说明' },
    file: { text: 'changed' },
  };
  store.save(scope, drafts);
  assert.equal(values.size, 0);
  store.setEnabled(scope.host, true);
  store.save(scope, drafts);
  assert.deepEqual(
    { ...store.load(scope) },
    {
      'chat:new': { text: '中文🙂草稿' },
      'terminal:one': { text: 'echo inspect' },
      git: { text: '提交说明' },
    },
  );
  assert.doesNotMatch([...values.values()].join(''), /private-image|changed/);
  store.save(scope, {});
  assert.deepEqual(store.load(scope), {});
});

test('手机草稿按主机、项目和分支隔离，关闭仅清除对应主机', () => {
  const { store } = fixture();
  store.setEnabled(scope.host, true);
  const other = { ...scope, host: 'other' };
  store.setEnabled(other.host, true);
  store.save(scope, { 'chat:one': { text: '原项目原会话' } });
  store.save(other, { 'chat:one': { text: '另一台主机' } });
  assert.deepEqual(store.load({ ...scope, branch: 'feature' }), {});
  assert.deepEqual(store.load({ ...scope, project: '/other' }), {});
  store.setEnabled(scope.host, false);
  store.setEnabled(scope.host, true);
  assert.deepEqual(store.load(scope), {});
  assert.equal(store.load(other)['chat:one']?.text, '另一台主机');
});

test('手机草稿七天过期并限制保留范围，超限不会覆盖已保存的副本', () => {
  const { store, advance } = fixture();
  store.setEnabled(scope.host, true);
  store.save(scope, { 'chat:new': { text: '早期' } });
  assert.throws(() => store.save(scope, { 'chat:new': { text: '文'.repeat(512 * 1024) } }), /文本草稿过多/);
  assert.equal(store.load(scope)['chat:new']?.text, '早期');
  advance(draftLifetime);
  assert.deepEqual(store.load(scope), {});
  for (let n = 0; n < 25; n++) {
    advance(1);
    store.save({ ...scope, project: '/p/' + n }, { 'chat:new': { text: String(n) } });
  }
  assert.deepEqual(store.load({ ...scope, project: '/p/0' }), {});
  assert.equal(store.load({ ...scope, project: '/p/24' })['chat:new']?.text, '24');
});
