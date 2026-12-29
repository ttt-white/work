import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginSnapshot } from '../src/mygo.ts';
import { createDesktopDraft, desktopDraftTargets } from '../src/chat/plugins/desktop-draft.ts';

function project() {
  const manifest = {
    key: 'local.test-desktop',
    name: '本机应用测试',
    hash: 'fixture-v1',
    execution: 'sandboxed-ui',
    problems: [],
    capabilities: ['testing:desktop', 'chat:read'],
    items: [{ id: 'desktop', kind: 'panels', frame: 'iframe', leftSidebarTitle: '本机应用测试' }],
  };
  const grants = manifest.capabilities.map((capability) => ({ capability, identity: '', project: '' }));
  return {
    installed: [{ enabled: true, current: { manifest }, grants }],
    identity: 'local1',
    project: '/example',
    epoch: '1',
  } as unknown as PluginSnapshot;
}
test('只有当前项目指定的整页可以取回一次选中文字', () => {
  const state = project();
  const [target] = desktopDraftTargets(state);
  assert.ok(target);
  const transfer = createDesktopDraft();
  const steps = '点击「提交」\n检查「完成」';
  assert.equal(transfer.stage(state, target, steps)?.item.id, 'desktop');
  assert.throws(() => transfer.take(state, { ...target, panel: 'other' }));
  assert.throws(() => transfer.take(state, { ...target, scope: { ...target.scope, hash: 'stale' } }));
  assert.deepEqual(transfer.take(state, target), { text: steps });
  assert.throws(() => transfer.take(state, target));
  for (const text of ['', '  ', '0\0x', '汉'.repeat(40961)]) assert.equal(transfer.stage(state, target, text), undefined);
});
test('切换项目、撤权、更新或停用时丢弃选区，返回后不可恢复', () => {
  const state = project();
  const [target] = desktopDraftTargets(state);
  assert.ok(target);
  for (const invalidate of [
    (s: PluginSnapshot) => {
      s.epoch = '2';
    },
    (s: PluginSnapshot) => {
      s.project = '/other';
    },
    (s: PluginSnapshot) => {
      s.identity = 'other';
    },
    (s: PluginSnapshot) => {
      s.installed[0]!.enabled = false;
    },
    (s: PluginSnapshot) => {
      s.installed[0]!.grants.pop();
    },
    (s: PluginSnapshot) => {
      s.installed[0]!.grants.shift();
    },
    (s: PluginSnapshot) => {
      s.installed[0]!.current.manifest.hash = 'changed';
    },
    (s: PluginSnapshot) => {
      s.installed[0]!.disabledFeatures = { 'leftSidebar/desktop': true };
    },
    (s: PluginSnapshot) => {
      s.installed[0]!.current.manifest.items[0]!.leftSidebarFrame = 'react';
    },
  ]) {
    const transfer = createDesktopDraft();
    const changed = structuredClone(state);
    invalidate(changed);
    assert.ok(transfer.stage(state, target, '检查「完成」'));
    transfer.invalidate(changed);
    assert.throws(() => transfer.take(state, target));
    assert.equal(transfer.stage(changed, target, '点击「确定」'), undefined);
  }
});
test('选中文字过期后不再可读', (t) => {
  const state = project();
  const [target] = desktopDraftTargets(state);
  assert.ok(target);
  const transfer = createDesktopDraft();
  assert.ok(transfer.stage(state, target, '检查「完成」'));
  const expired = Date.now() + 120001;
  t.mock.method(Date, 'now', () => expired);
  assert.throws(() => transfer.take(state, target));
});
