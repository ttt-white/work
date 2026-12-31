import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatDrafts, type DraftTarget } from '../../../src/chat/features/chat/lib/chat-drafts.ts';
import { migrateStorage } from '../../../src/chat/app/migrate-storage.ts';

function fixture() {
  const values = new Map<string, string>();
  const storage = {
    get length() { return values.size; },
    key(i: number) { return [...values.keys()][i] ?? null; },
    getItem(key: string) { return values.get(key) ?? null; },
    setItem(key: string, value: string) { values.set(key, value); },
    removeItem(key: string) { values.delete(key); },
    clear() { values.clear(); },
  };
  const open = (host = 'local') => createChatDrafts(() => storage, host + ':v2:', host + ':v1');
  return { open, storage };
}
function target(id: string, scope = 'a/main'): DraftTarget {
  return { id, scope, revision: '', agent: 'codex', source: 'history:' + id };
}

test('Work keeps local and remote drafts separate and leaves newer preferences intact', () => {
  const { storage } = fixture();
  createChatDrafts(() => storage, 'chat:session-draft:v2:', 'chat-workspace-drafts-v1').save(target('one'), '本机');
  createChatDrafts(() => storage, 'chat:remote:peer:chat:session-draft:v2:', 'legacy').save(target('one'), '远程');
  storage.setItem('chat-shell-preferences', 'old');
  storage.setItem('work-shell-preferences', 'new');
  storage.setItem('chat.source-control.base:/project/chat', 'chat');
  storage.setItem('chat:remote:peer:turn-receipts', '["chat-1"]');
  storage.setItem('chat:remote:peer:chat-shell-preferences', 'remote');
  storage.setItem('chat:unrelated', 'unchanged');
  migrateStorage(storage);
  migrateStorage(storage);
  const local = createChatDrafts(() => storage, 'work:session-draft:v2:', 'work-workspace-drafts-v1');
  const remote = createChatDrafts(() => storage, 'work:remote:peer:work:session-draft:v2:', 'legacy');
  assert.equal(local.load('/a', 'a/main')[0]?.text, '本机');
  assert.equal(remote.load('/a', 'a/main')[0]?.text, '远程');
  assert.equal(storage.getItem('work-shell-preferences'), 'new');
  assert.equal(storage.getItem('work.source-control.base:/project/chat'), 'chat');
  assert.equal(storage.getItem('work:remote:peer:turn-receipts'), '["chat-1"]');
  assert.equal(storage.getItem('work:remote:peer:work-shell-preferences'), 'remote');
  assert.equal(storage.getItem('chat:remote:peer:chat-shell-preferences'), null);
  assert.equal(storage.getItem('chat:unrelated'), 'unchanged');
});

test('Work leaves the original record intact if storage is full', () => {
  const { storage } = fixture();
  storage.setItem('chat:conversations:v1', '原始记录');
  storage.setItem = () => { throw new Error('quota'); };
  migrateStorage(storage);
  assert.equal(storage.getItem('chat:conversations:v1'), '原始记录');
});

test('清空已迁移的本机和远程草稿后，重复旧键不会让同一版本复活', () => {
  for (const remote of [false, true]) {
    const { storage } = fixture();
    const before = (remote ? 'chat:remote:peer:' : '') + 'chat:session-draft:v2:';
    const after = (remote ? 'work:remote:peer:' : '') + 'work:session-draft:v2:';
    const revision = '1790000000000:copy';
    const saved = JSON.stringify({ ...target('one'), text: '待清空' });
    storage.setItem(before + revision, saved);
    storage.setItem(after + revision, saved);
    migrateStorage(storage);
    assert.equal(storage.getItem(before + revision), null);
    const drafts = createChatDrafts(() => storage, after, 'legacy');
    const [draft] = drafts.load('/a', 'a/main');
    assert.equal(draft?.text, '待清空');
    drafts.save(draft!, '');
    migrateStorage(storage);
    assert.deepEqual(drafts.load('/a', 'a/main'), []);
  }
});

test('迁移不会清除有冲突或并发修改的草稿，也不清理其他同值偏好', () => {
  const { storage } = fixture();
  const old = 'chat:session-draft:v2:123:copy';
  const current = 'work:session-draft:v2:123:copy';
  storage.setItem(old, '甲');
  storage.setItem(current, '乙');
  storage.setItem('chat-shell-preferences', 'same');
  storage.setItem('work-shell-preferences', 'same');
  migrateStorage(storage);
  assert.equal(storage.getItem(old), '甲');
  assert.equal(storage.getItem(current), '乙');
  assert.equal(storage.getItem('chat-shell-preferences'), 'same');
  storage.setItem(current, '甲');
  const read = storage.getItem;
  storage.getItem = (key) => {
    const value = read(key);
    if (key === current) storage.setItem(old, '其他窗口写入');
    return value;
  };
  migrateStorage(storage);
  assert.equal(read(old), '其他窗口写入');
  assert.equal(read(current), '甲');
});

test('同工作树多聊天、分支和不同主机的同名项目分别保存，过期窗口不能清除其他版本', () => {
  const { open } = fixture();
  const a = open(), b = open();
  const one = target('one'), two = target('two');
  a.save(one, '第一份');
  a.save(two, '第二份');
  const stale = b.load('/a','a/main')[0]!;
  assert.equal(stale.source,'history:one');
  a.save(one,'第一份已修改');
  b.save(stale,'');
  b.save(two,'');
  open('remote').save(target('one'),'远程');
  a.save(target('one','a/dev'),'另一分支');
  assert.deepEqual(a.load('/a','a/main').map((d) => d.text), ['第一份已修改']);
  assert.equal(a.load('/a','a/dev')[0]?.text,'另一分支');
  assert.equal(open('remote').load('/a','a/main')[0]?.text,'远程');
});

test('两窗口编辑同一旧版本时都可找回，删除其中一份不影响另一份', () => {
  const { open } = fixture();
  const a=open(), b=open();
  a.save(target('one'),'原始');
  const left=a.load('/a','a/main')[0]!, right=b.load('/a','a/main')[0]!;
  a.save(left,'甲');
  b.save(right,'乙');
  const copies=open().load('/a','a/main');
  assert.deepEqual(copies.map((d)=>d.text).sort(),['乙','甲']);
  assert.notEqual(copies[0]?.id,copies[1]?.id);
  b.save(right,'');
  assert.deepEqual(a.load('/a','a/main').map((d)=>d.text),['甲']);
});

test('旧版逐工作区迁移一次，保留容量限制，损坏记录不影响其他草稿', () => {
  const { open,storage }=fixture();
  storage.setItem('local:v1',JSON.stringify({'/a':'旧稿','/b':'其他工作区'}));
  const a=open();
  const old=a.load('/a','a/main')[0]!;
  assert.equal(old.text,'旧稿');
  assert.equal(a.load('/a','a/main')[0]?.id,old.id);
  assert.equal(a.load('/b','b/main')[0]?.text,'其他工作区');
  assert.equal(storage.getItem('local:v1'),null);
  a.save(old,'');
  assert.equal(a.load('/a','a/main').length,0);
  storage.setItem('local:v2:0000:bad','bad');
  for(let i=0;i<31;i++) a.save(target('id'+i),'x'.repeat(40_002));
  const rows=a.load('/a','a/main');
  assert.equal(rows.length,30);
  assert(rows.every((d)=>d.text.length===40_000));
  assert(!rows.some((d)=>d.id==='id0'));
  const latest=rows.at(-1)!;
  storage.setItem=()=>{throw new Error('quota')};
  a.save(latest,'cannot save');
  assert.equal(a.load('/a','a/main').at(-1)?.text,latest.text);
});

test('自动命名工作树后草稿跟随新分支，迟到的确认仍只移除原版本', () => {
  const {open}=fixture();
  const local=open(), remote=open('peer');
  const original=target('first'), next=target('second');
  local.save(original,'发送中');
  local.save(next,'新输入');
  remote.save(target('first'),'另一主机');
  local.renameScope('a/main','a/named');
  assert.equal(local.load('/a','a/main').length,0);
  assert.deepEqual(local.load('/a','a/named').map((item)=>item.text),['发送中','新输入']);
  local.save(original,'');
  assert.deepEqual(local.load('/a','a/named').map((item)=>item.text),['新输入']);
  assert.equal(remote.load('/a','a/main')[0]?.text,'另一主机');
});
