import test from 'node:test';
import assert from 'node:assert/strict';
import { cost, usageGroups } from '../../../src/chat/features/agents/lib/usage.ts';
test('unknown usage, duplicate receipt and per-run grouping', () => {
  const r = {
    id: 'x',
    task: 't',
    at: Date.now(),
    model: 'm',
    agent: 'pi',
    project: '/p',
    run: 'alpha',
    input: 1e6,
    output: 2000,
    cache: 200,
    total: 1002200,
    price: { input: 1, output: 2, cache: 3 },
  };
  assert.equal(cost(r), 1.0046);
  const rows = usageGroups([r, r, { ...r, id: 'z', input: -1 }], 'run');
  assert.equal(rows[0]?.[1].count, 2);
  assert.equal(rows[0]?.[1].priced, 1);
  assert.equal(rows[0]?.[1].unknown, 1);
});
