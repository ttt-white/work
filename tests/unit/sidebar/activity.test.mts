import assert from 'node:assert/strict';
import test from 'node:test';
import { activityMarks, changeMark, pendingActivities } from '../../../src/chat/features/sidebar/lib/activity.ts';
import type { PendingWork } from '../../../src/mygo.ts';

test('待办去重保留项目、主机及运行边界，回执只属于当前业务版本', () => {
  const a = { kind: 'acceptance', project: '/a', id: 'd', runId: 'r', when: 2 } as PendingWork;
  const rows = (host: string) =>
    pendingActivities(host, [a, a, { ...a, project: '/b' }, { ...a, runId: 'r2' }], [], null, [], []);
  assert.equal(rows('a').size, 3);
  const id = [...rows('a').keys()][0]!;
  assert.ok(!rows('b').has(id));
  const marks = changeMark(activityMarks(null), id, 2, { read: true, until: 500 });
  assert.equal(marks.items[id]?.read, true);
  assert.deepEqual(changeMark(marks, id, 3, { read: false }).items[id], { read: false, stamp: 3, until: 0 });
  assert.equal(rows('a').get(id)?.kind, 'acceptance');
});
