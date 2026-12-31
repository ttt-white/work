import assert from 'node:assert/strict';
import test from 'node:test';
import type { Model } from '../../../src/mygo.ts';
import { AGENT_SPECS } from '../../../src/chat/agent-registry.ts';
import { perAgent } from '../../../src/chat/data.ts';
import { refreshRuntimeModels, sessionModelSelection } from '../../../src/chat/features/agents/lib/model-refresh.ts';

for (const spec of AGENT_SPECS.filter((spec) => spec.modelDiscovery !== 'none')) {
  test(`${spec.label}: fresh discovery replaces stale menus while failed or deferred discovery preserves them`, () => {
    const old: Model = {
      agent: spec.id,
      value: 'previous/same-model',
      label: '同名模型',
      default: true,
      efforts: ['low', 'high'],
      defaultEffort: 'high',
      fast: false,
      contextWindow: 8192,
    };
    const current: Model = { ...old, value: 'configured/same-model', efforts: ['max'], defaultEffort: 'max' };
    const runtime = { [spec.id]: [old] };
    const catalog = perAgent<Model[]>(() => []);
    catalog[spec.id] = [current];
    assert.equal(refreshRuntimeModels(runtime, catalog, [spec.id]), runtime, 'a failed probe is not a fresh menu');
    assert.equal(
      refreshRuntimeModels(runtime, catalog, [])[spec.id],
      undefined,
      'fresh provider IDs replace same-named cached models',
    );
    assert.deepEqual(runtime[spec.id], [old], 'invalidation must not mutate a shared snapshot');
    catalog[spec.id] = [];
    assert.equal(
      refreshRuntimeModels(runtime, catalog, [])[spec.id],
      spec.modelDiscovery === 'session' ? runtime[spec.id] : undefined,
      'session-only discovery must not be mistaken for an empty authoritative menu',
    );
  });

  test(`${spec.label}: native updates replace removed selections and preserve valid next-turn choices`, () => {
    const current: Model = {
      agent: spec.id,
      value: 'configured/current',
      label: '当前模型',
      default: true,
      efforts: ['max'],
      defaultEffort: 'max',
      fast: true,
      defaultFastMode: true,
      contextWindow: 8192,
    };
    const next: Model = { ...current, value: 'configured/next', default: false, efforts: [], defaultEffort: '' };
    const previous = { model: 'removed/model', effort: 'low', fastMode: false };
    assert.deepEqual(sessionModelSelection([current], current.value, previous), {
      model: current.value,
      effort: 'max',
      fastMode: true,
    });
    assert.equal(sessionModelSelection([], '', previous), previous, 'an empty update carries no replacement selection');
    const staged = { model: next.value, effort: 'high', fastMode: false };
    assert.equal(
      sessionModelSelection([current, next], current.value, staged),
      staged,
      'incomplete metadata must not erase a next-turn choice',
    );
    assert.equal(sessionModelSelection([current], 'unlisted', previous).model, current.value);
  });
}
