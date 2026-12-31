import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  formatMemory,
  formatCpu,
  groupResources,
  projectResources,
  resourceProjects,
  sortResources,
  sumResources,
  toggleResourceKey,
} from '../../../src/chat/features/resources/lib/resource-manager.ts';
import type { ResourceSession } from '../../../src/mygo.ts';

const session = (id: string, props: Partial<ResourceSession> = {}): ResourceSession => ({
  id,
  kind: 'pty',
  startedAt: 1000,
  workspace: '/work/alpha',
  tabId: '',
  agent: '',
  pid: 123,
  process: 'sh',
  directory: '/work/alpha',
  attached: false,
  otherWindow: false,
  work: 'idle',
  metrics: null,
  ...props,
});
const snapshot = (...sessions: ResourceSession[]) => ({ sessions, app: [], observedAt: 4000, capacity: 0, warning: '' });
const binding = (title: string, branch = 'main') => ({ path: '/work/alpha', title, branch, tabId: 'tab', groupId: 'group' });

test('resource formatting distinguishes unknown, measured zero and small usage', () => {
  assert.equal(formatCpu(Number.NaN), '—');
  assert.equal(formatCpu(0), '0%');
  assert.equal(formatCpu(0.3), '<1%');
  assert.equal(formatCpu(155.6), '156%');
  assert.equal(formatMemory(-1), '—');
  assert.equal(formatMemory(1023 * 2 ** 20), '1023 MB');
  assert.equal(formatMemory(2 ** 30), '1.0 GB');
  assert.equal(formatMemory(64 * 2 ** 30, true), '64 GB');
  assert.equal(formatMemory(102.2 * 2 ** 30), '102 GB');
  assert.equal(sumResources([{ metrics: null }]), null);
});

test('cleanup excludes background tabs, attached streams, new sessions, agent ownership and other windows', () => {
  const rows = projectResources(
    snapshot(
      session('orphan'),
      session('other', { otherWindow: true }),
      session('stream', { attached: true }),
      session('bg'),
      session('new', { startedAt: 1001 }),
      session('agent', { agent: 'codex' }),
      session('chat', { kind: 'chat', tabId: 'tab' }),
    ),
    new Map([
      ['bg', binding('Background')],
      ['other', binding('should not bind')],
      ['tab', binding('Dialog')],
    ]),
  );
  assert.deepEqual(
    rows.filter((row) => row.orphan).map((row) => row.id),
    ['orphan'],
  );
  assert.deepEqual(
    rows.filter((row) => row.binding).map((row) => row.title),
    ['Background', 'Dialog'],
  );
  assert.deepEqual(projectResources(undefined, new Map()), []);
});

test('project and worktree totals sort without duplicating linked checkouts or crossing window boundaries', () => {
  const rows = projectResources(
    snapshot(
      session('b', { metrics: { cpu: 0, memory: 0 } }),
      session('a', { metrics: { cpu: 4, memory: 2 } }),
      session('c', { workspace: '/checkout', metrics: { cpu: 1, memory: 6 } }),
      session('d', { workspace: 'C:\\work\\beta', metrics: { cpu: 7, memory: 1 } }),
      session('e', { otherWindow: true }),
      session('f'),
    ),
    new Map([
      ['b', binding('z')],
      ['a', binding('x')],
      ['f', binding('a')],
      ['c', binding('checkout', 'feature')],
    ]),
  );
  const groups = groupResources(rows, 'memory');
  assert.equal(groups.length, 4);
  const main = groups.find((group) => group.title === 'main');
  assert.deepEqual(
    main?.rows.map((row) => row.id),
    ['a', 'b', 'f'],
  );
  assert.deepEqual(main?.metrics, { cpu: 4, memory: 2 });
  assert.equal(groups.at(-1)?.metrics, null);
  assert.ok(groups.some((group) => group.title === 'beta'));
  const repos = resourceProjects(groups, 'cpu', (p) =>
    p.includes('beta') ? { path: p, name: 'beta' } : { path: '/work/alpha', name: 'alpha' },
  );
  assert.deepEqual(
    repos.map((r) => [r.title, r.groups.length, r.metrics]),
    [
      ['beta', 1, { cpu: 7, memory: 1 }],
      ['alpha', 3, { cpu: 5, memory: 8 }],
    ],
  );
  assert.equal(sortResources(repos, 'name')[0]?.title, 'alpha');
  assert.equal(repos[0]?.title, 'beta');
  const original = new Set(['a']);
  const updated = toggleResourceKey(original, 'b');
  assert.deepEqual([...original], ['a']);
  assert.deepEqual([...toggleResourceKey(updated, 'a')], ['b']);
});
