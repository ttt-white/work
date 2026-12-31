import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginSnapshot } from '../../../src/mygo.ts';
import { pluginRef } from '../../../src/chat/plugins/model.ts';
import { panelDraft } from '../../../src/chat/plugins/panels/panel-task.ts';

test('面板任务只能从当前项目打开本插件命令的原生审阅框', () => {
  const snapshot = {
    project: '/alpha',
    identity: 'alpha',
    epoch: '3',
    installed: [
      {
        enabled: true,
        running: true,
        current: {
          manifest: {
            key: 'local.test',
            hash: 'abc',
            main: 'worker.mjs',
            problems: [],
            capabilities: ['agent:launch', 'automation:write'],
            tasks: [{ id: 'review', slash: 'review-task', template: '{{input}}' }],
          },
        },
      },
    ],
  } as PluginSnapshot;
  const install = snapshot.installed[0]!;
  const manifest = install.current.manifest;
  const scope = pluginRef(snapshot, manifest);
  const params = {
    taskId: 'review',
    input: '任务内容',
    destination: 'automation',
    project: '/beta',
    message: true,
    groupId: 'other',
  };
  const draft = panelDraft(snapshot, scope, params);
  assert.equal('destination' in draft, false);
  assert.equal(draft.scope, scope);
  assert.equal(draft.project, '/alpha');
  assert.equal(draft.message, false);
  assert.equal(draft.groupId, '');
  assert.equal(draft.task, manifest.tasks[0]);
  for (const change of [{ taskId: 'external' }, { input: '' }, { input: '坏'.repeat(22000) }, { input: null }])
    assert.throws(() => panelDraft(snapshot, scope, { ...params, ...change }));
  for (const change of [{ identity: 'b' }, { project: '/b' }, { epoch: '2' }, { hash: 'no' }])
    assert.throws(() => panelDraft(snapshot, { ...scope, ...change }, params));
  install.running = false;
  assert.throws(() => panelDraft(snapshot, scope, params));
  install.running = true;
  manifest.capabilities = ['automation:write'];
  assert.equal(panelDraft(snapshot, scope, params).text, params.input);
  manifest.capabilities = [];
  assert.throws(() => panelDraft(snapshot, scope, params));
});
