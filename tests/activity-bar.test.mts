import assert from 'node:assert/strict';
import test from 'node:test';
import { activityPreferences, arrangeActivity, defaultActivityOrder, moveActivity, partitionActivity, type ActivityId } from '../src/chat/lib/activity-bar.ts';

test('activity settings discard invalid and duplicate entries while preserving the arranged order', () => {
  assert.deepEqual(activityPreferences(null), { side: false, order: defaultActivityOrder });
  assert.deepEqual(activityPreferences({ side: 1, order: ['search', 'removed', 'files', 'search', 'changes'] }), {
    side: false,
    order: ['search', 'files', 'ai-vault', 'changes'],
  });
  assert.deepEqual(activityPreferences({ side: true, order: ['files'] }), { side: true, order: defaultActivityOrder });
});

test('activity movement keeps orientation and ignores a missing destination or same-item drop', () => {
  const initial = activityPreferences({ side: true });
  const next = moveActivity(initial, 'search', 'files');
  assert.deepEqual(next, { side: true, order: ['search', 'files', 'ai-vault', 'changes'] });
  assert.deepEqual(moveActivity(next, 'search', 'changes'), initial);
  assert.deepEqual(initial.order, defaultActivityOrder);
  assert.equal(moveActivity(initial, 'files', 'files'), initial);
  assert.equal(moveActivity(initial, 'search', undefined), initial);
});

const board = 'panel:local.sample/board';
const log = 'panel:local.sample/log';
const pluginOrder: ActivityId[] = [board, 'files', log, 'ai-vault', 'changes', 'search'];

test('activity preferences skip invalid plugin IDs, keeping missing plugins in their saved slots', () => {
  const prefs = activityPreferences({ side:true, order:[board, 'panel:/', 'panel:/log', 'panel:a/b/c', null, ...pluginOrder] });
  assert.deepEqual(prefs.order,pluginOrder);
  const available = [...defaultActivityOrder,log] as ActivityId[];
  const visible = arrangeActivity(prefs,available);
  assert.deepEqual(visible,pluginOrder.slice(1));
  const next = moveActivity(prefs,'search',log,visible);
  assert.deepEqual(next.order,[board,'files','search',log,'ai-vault','changes']);
  assert.deepEqual(arrangeActivity(next,[...available,board]),next.order);
  assert.equal(next.side,true);
  assert.deepEqual(prefs.order,pluginOrder);
});

test('late plugin registration appends a panel exactly once and a hidden middle slot survives reordering',()=>{
  const initial = activityPreferences(null);
  const added = arrangeActivity(initial,[...defaultActivityOrder,board,board,log]);
  assert.deepEqual(added,[...defaultActivityOrder,board,log]);
  const prefs = activityPreferences({order:pluginOrder});
  const visible = arrangeActivity(prefs,[...defaultActivityOrder,board]);
  const next=moveActivity(prefs,board,'changes',visible);
  assert.deepEqual(next.order,['files','ai-vault',log,'changes',board,'search']);
  assert.equal(moveActivity(prefs,log,board,visible),prefs);
});

test('overflow keeps the active panel reachable and reserves space for More, even after resizing',()=>{
  for (const active of pluginOrder) {
    for(const slots of [0,1,2,3,4,5,6,7,Infinity]) {
      const {visible, overflow}=partitionActivity(pluginOrder,active,slots);
      assert.ok(visible.includes(active));
      assert.equal(visible.length + overflow.length,pluginOrder.length);
      assert.deepEqual(new Set([...visible,...overflow]),new Set(pluginOrder));
      assert.deepEqual(overflow,pluginOrder.filter(id=>!visible.includes(id)));
      assert.equal(visible.length,slots>=pluginOrder.length ? pluginOrder.length : Math.max(1,slots-1));
    }
  }
  const {visible, overflow}=partitionActivity(pluginOrder,'search',4);
  assert.deepEqual(visible,[board,'files','search']);
  const placed=moveActivity(activityPreferences({order:pluginOrder}),'search',board,visible,overflow);
  assert.deepEqual(placed.order,['search',board,'files',log,'ai-vault','changes']);
});
