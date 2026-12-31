import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginSnapshot } from '../../../src/mygo.ts';
import { pluginRef } from '../../../src/chat/plugins/model.ts';
import { panelDraft, panelTask, panelTaskManifest, supportsPanelTask } from '../../../src/chat/plugins/panels/panel-task.ts';

function fixture() {
  const snapshot = {
    project: '/alpha',
    identity: 'local:alpha',
    epoch: '1',
    installed: [
      {
        enabled: true,
        running: true,
        current: {
          manifest: {
            key: 'local.chat-dingtalk',
            hash: 'v1',
            main: 'worker.mjs',
            problems: [],
            tasks: [
              { id: 'follow-up', slash: 'ding-task', template: '{{input}}' },
              { id: 'message', slash: '', messageAction: true },
            ],
            capabilities: ['agent:launch', 'automation:write'],
          },
        },
      },
    ],
  } as PluginSnapshot;
  const install = snapshot.installed[0]!;
  const manifest = install.current.manifest;
  const scope = pluginRef(snapshot, manifest);
  const params = { command: 'follow-up', input: '跟进', destination: 'workbench' };
  return { snapshot, install, manifest, scope, params };
}

test('只有含任务命令和对应能力的普通面板可请求三个目标的草稿', () => {
  const { snapshot, manifest, scope, params } = fixture();
  assert.ok(supportsPanelTask('panels', manifest));
  assert.ok(!supportsPanelTask('customEditors', manifest));
  assert.ok(!supportsPanelTask('worker', manifest));
  for (const destination of ['workbench', 'orchestration', 'automation']) {
    const intent = panelTask(snapshot, scope, { ...params, destination, message: true, groupId: 'other' });
    assert.equal(intent.destination, destination);
    assert.equal(intent.kind, 'task');
    assert.equal(intent.task.id, params.command);
    assert.equal(intent.text, params.input);
    assert.equal(intent.message, false);
    assert.equal(intent.groupId, '');
    assert.equal(intent.scope, scope);
    assert.equal(intent.project, scope.project);
  }
  manifest.capabilities = ['automation:write'];
  assert.throws(() => panelTask(snapshot, scope, params), /权限/);
  assert.throws(() => panelTask(snapshot, scope, { ...params, destination: 'orchestration' }), /权限/);
  manifest.capabilities = ['agent:launch'];
  assert.throws(() => panelTask(snapshot, scope, { ...params, destination: 'automation' }), /权限/);
  manifest.capabilities = [];
  assert.ok(!supportsPanelTask('panels', manifest));
  manifest.capabilities = ['agent:launch'];
  manifest.tasks.shift();
  assert.ok(!supportsPanelTask('panels', manifest));
});

test('面板和菜单只能打开当前启用的任务，两个草稿接口均重新校验任务 ID', () => {
  const { snapshot, install, manifest, scope, params } = fixture();
  const draft = { taskId: params.command, input: params.input };
  install.disabledFeatures = { 'chat/follow-up': true };
  assert.equal(supportsPanelTask('panels', panelTaskManifest(snapshot, scope)!), false);
  assert.throws(() => panelTask(snapshot, scope, params), /未声明/);
  assert.throws(() => panelDraft(snapshot, scope, draft), /未声明/);
  manifest.tasks.push({ ...manifest.tasks[0]!, id: 'another', slash: 'another' });
  assert.ok(supportsPanelTask('panels', panelTaskManifest(snapshot, scope)!));
  assert.throws(() => panelDraft(snapshot, scope, draft), /未声明/);
  assert.equal(panelDraft(snapshot, scope, { ...draft, taskId: 'another' }).task.id, 'another');
  install.disabledFeatures = {};
  assert.equal(panelDraft(snapshot, scope, draft).task.id, 'follow-up');
  assert.equal(manifest.tasks.length, 3);
});

test('项目、插件、进程与权限必须仍有效', () => {
  const { snapshot, install, manifest, scope, params } = fixture();
  assert.throws(() => panelTask(null, scope, params));
  for (const patch of [{ epoch: '2' }, { identity: 'beta' }, { project: '/beta' }, { hash: 'v2' }, { key: 'other' }])
    assert.throws(() => panelTask(snapshot, { ...scope, ...patch }, params));
  install.running = false;
  assert.throws(() => panelTask(snapshot, scope, params));
  install.running = true;
  install.enabled = false;
  assert.throws(() => panelTask(snapshot, scope, params));
  install.enabled = true;
  manifest.problems = ['无效'];
  assert.throws(() => panelTask(snapshot, scope, params));
  manifest.problems = [];
  for (const patch of [{ identity: '' }, { project: '' }])
    assert.throws(() => panelTask({ ...snapshot, ...patch }, { ...scope, ...patch }, params));
});

test('拒绝无效目标、未声明的命令、空值和超过字节数的文字', () => {
  const { snapshot, scope, params } = fixture();
  for (const patch of [
    { command: 'other' },
    { command: 'message' },
    { destination: 'run' },
    { input: ' ' },
    { input: 'a\0b' },
    { input: 7 },
    { input: '群'.repeat(22000) },
  ])
    assert.throws(() => panelTask(snapshot, scope, { ...params, ...patch }));
  assert.equal(panelTask(snapshot, scope, { ...params, input: 'a'.repeat(65536) }).text.length, 65536);
});
