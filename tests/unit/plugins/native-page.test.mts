import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginNativeRect, PluginNativeSession, PluginSnapshot } from '../../../src/mygo.ts';
import {
  featureItems,
  leftSidebarPanels,
  pendingPluginGrants,
  rightSidebarPanels,
  trustsNative,
} from '../../../src/chat/plugins/model.ts';
import { intersection } from '../../../src/chat/plugins/panels/native-geometry.ts';
import { nativeSession } from '../../../src/chat/plugins/panels/native-session.ts';

const scope = { key: 'local.example', hash: 'version1', identity: 'project1', project: '/one', epoch: '1' };
const rect = { x: 60, y: 40, width: 600, height: 400, occlusions: [] };

test('原生页面只提供左侧入口，统一授权、Worker 信任和旧包哈希均不能启动它', () => {
  const manifest = {
    key: scope.key,
    hash: scope.hash,
    execution: 'trusted-native',
    capabilities: ['workspace:read', 'native:view'],
    items: [{ kind: 'panels', id: 'main', frame: 'native', leftSidebarTitle: '示例' }],
    problems: [],
  };
  const snapshot = {
    installed: [{ current: { manifest }, enabled: true, trusted: true, grants: [] }],
  } as unknown as PluginSnapshot;
  const install = snapshot.installed[0]!;
  assert.deepEqual(
    featureItems(install.current.manifest).map((c) => c.kind),
    ['leftSidebar'],
  );
  assert.equal(rightSidebarPanels(snapshot).length, 0);
  assert.equal(leftSidebarPanels(snapshot).length, 1);
  assert.deepEqual(pendingPluginGrants(install), ['workspace:read']);
  assert.equal(trustsNative(install), false);
  install.nativeTrustHash = scope.hash;
  assert.equal(trustsNative(install), false);
  install.grants.push({ capability: 'native:view' });
  assert.equal(trustsNative(install), true);
  manifest.hash = 'version2';
  assert.equal(trustsNative(install), false);
});

test('浮层只裁切内容区内的交叠区域，贴边工具栏不遮住画面', () => {
  assert.equal(intersection(rect, { x: 0, y: 0, width: 60, height: 500 }), null);
  assert.deepEqual(intersection(rect, { x: 25, y: 2, width: 80, height: 70 }), { x: 60, y: 40, width: 45, height: 32 });
});

function fixture() {
  const actions: string[] = [];
  const statuses: string[] = [];
  const opened = Promise.withResolvers<PluginNativeSession>();
  const host = {
    async nativeOpen(ref: typeof scope, panel: string, instance: string) {
      actions.push('open ' + ref.epoch + ' ' + panel + ' ' + instance);
      return opened.promise;
    },
    async nativeLayout(id: string, bounds: PluginNativeRect, visible: boolean, focus: boolean) {
      actions.push([id, visible ? 'show' : 'hide', bounds.width, focus].join(' '));
    },
    async nativeClose(id: string) {
      actions.push(id + ' close');
    },
  };
  const make = (epoch: string) => nativeSession(host, { ...scope, epoch }, 'main', (status) => statuses.push(status));
  return { actions, statuses, opened, make };
}

test('视图重挂时等前一个异步启动完成且已隐藏，再用新作用域关联原进程', async () => {
  const { actions, statuses, opened, make } = fixture();
  const previous = make('1');
  const opening = previous.layout(rect);
  await Promise.resolve();
  const leaving = previous.detach();
  const next = make('2');
  const returning = next.layout(rect);
  opened.resolve({ id: 'existing' });
  await Promise.all([opening, leaving, returning]);
  assert.deepEqual(actions, ['open 1 main leftSidebar:main', 'existing hide 600 false', 'open 2 main leftSidebar:main']);
  assert.deepEqual(statuses, ['']);
  const resizing = next.layout({ ...rect, width: 620 });
  next.layout({ ...rect, width: 640 });
  await resizing;
  assert.equal(actions.at(-1), 'existing show 640 false');
  await next.layout(null);
  await next.layout(rect);
  assert.equal(actions.at(-1), 'existing show 600 true');
  await next.close();
  assert.equal(actions.at(-1), 'existing close');
});

test('在后台或启动期间异常退出后，改变尺寸、恢复显示都不能自动执行原生程序', async () => {
  for (const background of [true, false]) {
    const { actions, statuses, opened, make } = fixture();
    const page = make('1');
    const opening = page.layout(rect);
    await Promise.resolve();
    if (background) opened.resolve({ id: 'dead', reason: '异常退出' });
    else {
      page.signal({
        ...scope,
        type: 'native',
        instance: 'leftSidebar:main',
        data: JSON.stringify({ kind: 'crashed', id: 'dead', message: '异常退出' }),
      });
      opened.resolve({ id: 'dead' });
    }
    await opening;
    await page.layout(null);
    await page.layout(rect);
    assert.deepEqual(statuses, ['异常退出']);
    assert.equal(page.needsConfirmation(), false);
    assert.deepEqual(actions, ['open 1 main leftSidebar:main']);
    await page.close();
    assert.equal(actions.at(-1), 'dead close');
  }
});
