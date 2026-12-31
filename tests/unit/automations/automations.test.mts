import test from 'node:test';
import assert from 'node:assert/strict';
import { automationLocation, automationParent, sameAutomationPage } from '../../../src/chat/features/automations/lib/automation-navigation.ts';
import {
  allTasks,
  automationGroups,
  initialAutomation,
  matchesText,
  navigateIndex,
  nextRunTime,
  relativeTime,
  pickerRule,
  queryTooLong,
  rulePicker,
  runState,
  runStats,
  scheduleLabel,
  templates,
} from '../../../src/chat/features/automations/lib/automations.ts';
import type { Automation, AutomationConfig, AutomationRun } from '../../../src/mygo.ts';

const config = initialAutomation('/project', '/worktree', 'pi');
const task = (id: string, values: Partial<AutomationConfig> = {}, lastRunAt = 0) =>
  ({ id, config: { ...config, name: id, ...values }, lastRunAt }) as Automation;
const run = (automationId: string, status: string, createdAt: number, number = 1) =>
  ({ automationId, status, createdAt, number }) as AutomationRun;

test('automation run navigation retains its originating list or task tab on return', () => {
  const list = automationLocation();
  const dashboard = { ...list, dashboard: true };
  const task = automationLocation('review');
  const history = { ...task, history: true };
  assert.deepEqual(automationParent(automationLocation('', 'run-1')), dashboard);
  assert.deepEqual(automationParent(automationLocation('review', 'run-1')), task);
  assert.deepEqual(automationParent({ ...history, runId: 'run-1' }), history);
  assert.deepEqual(automationParent(history), task);
  assert.deepEqual(automationParent(task), list);
  assert.equal(automationParent(list), null);
  assert.equal(automationParent(dashboard), null);
});

test('navigation deduplicates a run across entry points but keeps lists, tabs, tasks and different runs distinct', () => {
  const task = automationLocation('review');
  const run = automationLocation('review', 'run-1');
  assert.ok(sameAutomationPage(run, { ...run, history: true }));
  assert.ok(sameAutomationPage(run, automationLocation('', 'run-1')));
  assert.ok(!sameAutomationPage(run, automationLocation('review', 'run-2')));
  assert.ok(!sameAutomationPage(task, run));
  assert.ok(!sameAutomationPage(task, { ...task, history: true }));
  assert.ok(!sameAutomationPage(task, automationLocation('other')));
  assert.ok(!sameAutomationPage(automationLocation(), { ...automationLocation(), dashboard: true }));
});

test('schedule presets round trip without changing nonstandard cron and RRULE expressions', () => {
  for (const rule of [
    'FREQ=HOURLY;BYMINUTE=5',
    'FREQ=DAILY;BYHOUR=0;BYMINUTE=0',
    'FREQ=WEEKLY;BYDAY=SU;BYHOUR=23;BYMINUTE=59',
    'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0',
  ]) {
    assert.notEqual(rulePicker(rule).preset, 'custom');
    assert.equal(pickerRule(rulePicker(rule)), rule);
  }
  for (const rule of [
    '25 3 * * 3,5',
    'FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=25',
    'FREQ=HOURLY;BYMINUTE=78',
    'FREQ=DAILY;BYHOUR=24;BYMINUTE=0',
  ]) {
    assert.equal(rulePicker(rule).preset, 'custom');
    assert.equal(pickerRule(rulePicker(rule)), rule);
  }
  assert.equal(pickerRule({ preset: 'daily', day: 0, time: '13:72', custom: '' }), '');
  assert.equal(pickerRule(rulePicker(config.rule), true), '0 9 * * 1-5');
  assert.equal(scheduleLabel(config.rule), '工作日 09:00');
  assert.equal(scheduleLabel('FREQ=WEEKLY;BYDAY=SU;BYHOUR=9;BYMINUTE=0'), '每周日 09:00');
});

test('Chinese templates apply their own schedule without changing project, permissions or agent', () => {
  assert.equal(templates.length, 4);
  for (const template of templates) {
    const next = initialAutomation('/project', '/worktree', 'pi', template);
    assert.match(next.prompt, /\p{Script=Han}/u);
    assert.equal(next.rule, pickerRule(template.schedule));
    assert.equal(next.missedRunGraceMinutes, template.grace);
    assert.equal(next.allowEdits, false);
    assert.equal(next.agent, 'pi');
    assert.equal(next.workspacePath, '/worktree');
  }
});

test('host, status, latest run, text and agent filters compose for project tasks', () => {
  const items = [
    task('a', { name: 'Cafe\u0301 代码' }),
    task('b', { agent: 'codex' }),
    task('c', { enabled: false, agent: 'claude' }),
    task('d'),
    task('e'),
  ];
  const runs = [
    run('a', 'dispatch_failed', 1),
    run('a', 'completed', 2),
    run('b', 'completed', 1),
    run('c', 'dispatch_failed', 3),
    run('d', 'skipped_unavailable', 4),
  ];
  const filter = { ...allTasks, hosts: ['local'], agents: ['pi'], enabled: 'enabled', lastRun: 'success' } as const;
  const filtered = automationGroups(items, runs, 'CAFÉ', { ...filter, hosts: ['local'], agents: ['pi'] }, null, new Set());
  assert.deepEqual(filtered.groups.active, [items[0]]);
  assert.equal(filtered.last.get('a')?.createdAt, 2);
  assert.deepEqual(automationGroups(items, runs, '', { ...allTasks, agents: ['codex'] }, null, new Set()).groups.active, [
    items[1],
  ]);
  assert.deepEqual(automationGroups(items, runs, '', { ...allTasks, agents: ['pi'] }, null, new Set()).groups.active, [
    items[0],
    items[4],
  ]);
  assert.deepEqual(automationGroups(items, runs, '', { ...allTasks, hosts: ['remote'] }, null, new Set()).groups, {
    active: [],
    paused: [],
    attention: [],
  });
  assert.deepEqual(automationGroups(items, runs, '', allTasks, null, new Set(['e'])).groups, {
    active: [items[0], items[1]],
    paused: [items[2]],
    attention: [items[3], items[4]],
  });
  assert.deepEqual(automationGroups(items, runs, '', { ...allTasks, lastRun: 'never' }, null, new Set()).groups.active, [
    items[4],
  ]);
});

test('sort uses the displayed run time, preserves unknown history, breaks ties by id and leaves inputs intact', () => {
  const items = [task('z', { name: 'same' }, 90), task('a', { name: 'same' }, 30), task('b', { name: 'same' })];
  const runs = [run('z', 'completed', 11), run('z', 'completed', 11, 2)];
  const view = automationGroups(items, runs, '', allTasks, { field: 'lastRun', asc: true }, new Set());
  assert.equal(view.last.get('z')?.number, 2);
  assert.deepEqual(
    view.groups.active.map((t) => t.id),
    ['b', 'z', 'a'],
  );
  assert.deepEqual(
    automationGroups(items, runs, '', allTasks, { field: 'name', asc: false }, new Set()).groups.active.map((t) => t.id),
    ['a', 'b', 'z'],
  );
  assert.deepEqual(automationGroups(items, runs, '', { ...allTasks, lastRun: 'never' }, null, new Set()).groups.active, [
    items[2],
  ]);
  assert.deepEqual(
    items.map((t) => t.id),
    ['z', 'a', 'b'],
  );
});

test('search byte cap, keyboard boundaries, skipped runs and time windows', () => {
  assert.equal(queryTooLong('文'.repeat(682)), false);
  assert.equal(queryTooLong('文'.repeat(683)), true);
  assert.ok(matchesText('  CAFÉ  ', ['Cafe\u0301']));
  assert.equal(navigateIndex('End', -1, 0), -1);
  assert.equal(navigateIndex('ArrowUp', -1, 3), 2);
  assert.equal(navigateIndex('ArrowDown', 2, 3), 2);
  const day = 86400000,
    now = 9 * day;
  const runs = [
    run('a', 'completed', now - day),
    run('b', 'dispatch_failed', now - 7 * day),
    run('c', 'cancelled', now),
    run('d', 'skipped_precheck', now),
    run('e', 'completed', now + 1),
    run('f', 'dispatch_failed', now - 7 * day - 1),
  ];
  assert.deepEqual(runs.map(runState), ['success', 'failed', 'cancelled', 'skipped', 'success', 'failed']);
  assert.deepEqual(runStats(runs, now), { daySuccess: 1, dayFailed: 0, weekSuccess: 1, weekFailed: 1 });
});

test('relative times round across hours and days and distinguish overdue tasks', () => {
  const now = 5 * 86400000;
  assert.equal(relativeTime(0, now), '从未运行');
  assert.equal(relativeTime(now - 59999, now), '现在');
  assert.equal(relativeTime(now - 3570000, now), relativeTime(now - 3600000, now));
  assert.equal(relativeTime(now + 84600000, now), relativeTime(now + 86400000, now));
  assert.equal(nextRunTime(now - 59999, now), '现在');
  assert.equal(nextRunTime(now - 60000, now), '已到期');
  assert.equal(nextRunTime(now + 60000, now), relativeTime(now + 60000, now));
});
